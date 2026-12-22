import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { SETUP_DISMISSED, fail, mockApi, ok, sessionView, signedInRoutes, type Handler } from '../../test/mockApi';
import { renderApp } from '../../test/render';

afterEach(() => vi.unstubAllGlobals());

const MAPPING = (state: 'missing' | 'incomplete' | 'ok' | 'unchecked' = 'missing', extra: Record<string, unknown> = {}) => ({ state, problems: [], rows: null, ...extra });

const DRAFT = (overrides: Record<string, unknown> = {}) => ({
  configured: true,
  draft: { id: 'd-1', version: 3, updatedAt: '2026-12-01T08:00:00.000Z' },
  source: { exportName: null, manifestSha256: null, seal: 'unchecked', sealProblems: [] },
  scope: { cutoverDate: null, closedThroughYear: null, closedThroughChosen: false, assumeBaseCurrency: false, foreignCurrencyOpenYears: null, foreignCurrencyNeeded: false },
  plan: { state: 'source_missing', code: null },
  mappings: { bank: MAPPING(), account: MAPPING(), invoice: MAPPING() },
  undecided: null,
  invoiceArchive: { planned: null, archived: 0, available: false },
  decisions: { stored: 0, stale: null, unknown: null },
  ...overrides,
});

/** A draft with export, years (closed through 2025, cut-over 2026-11-30) and a plan. */
const READY = (overrides: Record<string, unknown> = {}) =>
  DRAFT({
    source: { exportName: 'export-1', manifestSha256: 'a'.repeat(64), seal: 'ok', sealProblems: [] },
    scope: { cutoverDate: '2026-11-30', closedThroughYear: 2025, closedThroughChosen: true, assumeBaseCurrency: false, foreignCurrencyOpenYears: null, foreignCurrencyNeeded: false },
    plan: { state: 'ready', code: null },
    mappings: { bank: MAPPING('ok', { rows: 2 }), account: MAPPING('ok', { rows: 3 }), invoice: MAPPING('missing') },
    undecided: 0,
    ...overrides,
  });

const REPORT = (extra: Record<string, unknown> = {}) => ({
  sourceSystem: 'sevdesk',
  mode: 'dry_run',
  cutover: '2026-11-30',
  closedThroughYear: 2025,
  rowsRead: { vouchers: 40 },
  missingResources: [],
  blockingResources: [],
  blockingTaxYears: [],
  planned: {
    accounts: { booking: 5, check: 2, technical: 1 },
    receipts: 31,
    receiptsWithFile: 29,
    contacts: 7,
    entries: 33,
    entryLines: 80,
    years: [
      { year: 2024, mode: 'closed', receipts: 12, receiptsWithFile: 12, entries: 13, documentsLater: 0, paymentsLater: 0 },
      { year: 2026, mode: 'open', receipts: 0, receiptsWithFile: 0, entries: 0, documentsLater: 4, paymentsLater: 1 },
    ],
    yearsToClose: [2024, 2025],
  },
  problems: [
    { reason: 'currency_foreign', kind: 'voucher', count: 2, disposition: 'skipped' },
    { reason: 'brand_new_reason_code', kind: 'invoice', count: 1, disposition: 'flagged' },
    { reason: 'document_partly_paid_at_boundary', kind: 'voucher', count: 5, disposition: 'flagged' },
    { reason: 'bank_mapping_missing', kind: 'resource', count: 1, disposition: 'flagged' },
    { reason: 'estimate_draft', kind: 'estimate', count: 3, disposition: 'info' },
    { reason: 'position_empty', kind: 'position', count: 1, disposition: 'info' },
  ],
  ...extra,
});

const PREVIEW = (extra: Record<string, unknown> = {}) => ({
  report: REPORT(),
  startDate: { proposed: '2026-01-01', latest: '2026-01-01' },
  seal: 'ok',
  mappings: { bank: MAPPING('ok'), account: MAPPING('ok'), invoice: MAPPING('missing') },
  undecided: 0,
  decisions: { stored: 0, stale: 0, unknown: 0 },
  ...extra,
});

const IDLE = { state: 'idle', origin: 'none', startedAt: null, finishedAt: null, progress: [], report: null, failure: null, run: null };

const SCOPES = ['ledger:read', 'import:read', 'import:write'];

function routes(overrides: Record<string, Handler> = {}, scopes = SCOPES) {
  return signedInRoutes({
    'GET /api/auth/session': () => ok(sessionView({ scopes })),
    'POST /api/commands/import_draft.get': () => ok(READY()),
    'POST /api/commands/import_draft.list_sources': () => ok({ sources: [{ name: 'export-1', hasManifest: true }, { name: 'export-2', hasManifest: false }] }),
    'POST /api/commands/import_draft.preview': () => ok(PREVIEW()),
    'POST /api/commands/import_draft.run_status': () => ok(IDLE),
    'POST /api/commands/import_draft.fetch_status': () => ok({ state: 'idle', startedAt: null, finishedAt: null, progress: null, failureCode: null, exportName: null }),
    ...overrides,
  });
}

describe('import: the steps', () => {
  it('shows all nine steps with a short state each and keeps the step in the address', async () => {
    mockApi(routes({ 'POST /api/commands/import_draft.get': () => ok(READY({ undecided: 4 })) }));
    const user = userEvent.setup();
    const view = renderApp('/settings/import');
    const nav = await screen.findByRole('navigation', { name: 'Schritte des Imports' });
    const items = within(nav).getAllByRole('listitem');
    expect(items).toHaveLength(9);
    expect(items.map((item) => item.querySelector('span')?.textContent)).toEqual(['Export', 'Jahre', 'Steuerprofil', 'Bankkonten', 'Buchungskonten', 'Ausgangsrechnungen', 'Probelauf-Bericht', 'Nicht übernommene Belege', 'Import starten']);
    expect(within(items[0] as HTMLElement).getByText('Gewählt: export-1')).toBeInTheDocument();
    expect(within(items[1] as HTMLElement).getByText('Umstieg 30.11.2026, abgeschlossen bis 2025')).toBeInTheDocument();
    expect(within(items[2] as HTMLElement).getByText('Gilt ab 01.01.2026')).toBeInTheDocument();
    expect(within(items[3] as HTMLElement).getByText('Vollständig')).toBeInTheDocument();
    expect(within(items[5] as HTMLElement).getByText('Nicht gespeichert')).toBeInTheDocument();
    expect(within(items[6] as HTMLElement).getByText('Bereit zum Ansehen')).toBeInTheDocument();
    expect(within(items[7] as HTMLElement).getByText('4 offen')).toBeInTheDocument();
    expect(await within(items[8] as HTMLElement).findByText('Nicht gestartet')).toBeInTheDocument();
    expect(within(items[0] as HTMLElement).getByRole('link')).toHaveAttribute('aria-current', 'page');

    await user.click(within(nav).getByRole('link', { name: /Jahre/u }));
    expect(await screen.findByRole('heading', { name: 'Jahre', level: 2 })).toBeInTheDocument();
    expect(view.history.location.search).toContain('step=scope');
  });

  it('opens at the step named in the address', async () => {
    mockApi(routes({ 'POST /api/commands/import_draft.get': () => ok(READY({ undecided: 2 })), 'POST /api/commands/import_draft.list_exceptions': () => ok({ total: 0, items: [], next: null, groups: [] }) }));
    renderApp('/settings/import?step=exceptions');
    expect(await screen.findByRole('heading', { name: 'Nicht übernommene Belege', level: 2 })).toBeInTheDocument();
    expect(await screen.findByText('Kein Beleg fällt aus dem Import heraus. Es gibt nichts zu entscheiden.')).toBeInTheDocument();
  });

  it('explains MARIE_IMPORT_DIR when the server has no import folder', async () => {
    mockApi(routes({ 'POST /api/commands/import_draft.get': () => ok({ ...DRAFT(), configured: false, draft: null }) }));
    renderApp('/settings/import');
    expect(await screen.findByText('Der Import ist auf diesem Server nicht eingerichtet')).toBeInTheDocument();
    expect(screen.getByText(/MARIE_IMPORT_DIR/u)).toBeInTheDocument();
    expect(screen.queryByRole('navigation', { name: 'Schritte des Imports' })).not.toBeInTheDocument();
  });

  it('explains it as well when a command is refused with import_not_configured', async () => {
    mockApi(routes({ 'POST /api/commands/import_draft.get': () => fail(409, 'domain_error', 'The import is not set up.', { code: 'import_not_configured' }) }));
    renderApp('/settings/import');
    expect(await screen.findByText('Der Import ist auf diesem Server nicht eingerichtet')).toBeInTheDocument();
  });

  it('is offered in the settings only with the scope import:read', async () => {
    mockApi(routes({}, ['ledger:read']));
    const view = renderApp('/settings');
    await screen.findByRole('heading', { name: 'Einstellungen', level: 1 });
    expect(screen.queryByTestId('import-link')).not.toBeInTheDocument();
    view.unmount();

    mockApi(routes());
    renderApp('/settings');
    expect(await screen.findByTestId('import-link')).toHaveAttribute('href', '/settings/import');
  });
});

describe('import: source', () => {
  it('lists the exports, says what the seal check found and chooses one', async () => {
    const api = mockApi(
      routes({
        'POST /api/commands/import_draft.get': (call) =>
          ok(call.body?.checkSeal === true ? READY({ source: { exportName: 'export-1', manifestSha256: 'a'.repeat(64), seal: 'mismatch', sealProblems: [{ code: 'manifest_file_changed', count: 2 }] } }) : READY()),
        'POST /api/commands/import_draft.set_source': () => ok({ exportName: 'export-2', seal: 'missing', manifestSha256: null, version: 4 }),
      }),
    );
    const user = userEvent.setup();
    renderApp('/settings/import');
    const list = await screen.findByRole('group', { name: 'Exporte im Importordner' });
    expect(within(list).getByRole('radio', { name: /export-1/u })).toBeChecked();
    expect(within(list).getByText('ohne Manifest')).toBeInTheDocument();
    const seal = await screen.findByTestId('import-seal');
    expect(await within(seal).findByText(/Das Siegel stimmt nicht/u)).toBeInTheDocument();
    expect(within(seal).getByText('manifest_file_changed: 2')).toBeInTheDocument();

    await user.click(within(list).getByRole('radio', { name: /export-2/u }));
    await user.click(screen.getByRole('button', { name: 'Diesen Export wählen' }));
    await waitFor(() => expect(api.callsTo('POST /api/commands/import_draft.set_source')).toHaveLength(1));
    expect(api.callsTo('POST /api/commands/import_draft.set_source')[0]?.body).toEqual({ exportName: 'export-2' });
    expect(await screen.findByText('Der Export export-2 ist gewählt.')).toBeInTheDocument();
  });

  it('says plainly when an export has no manifest, and when the seal holds', async () => {
    mockApi(routes({ 'POST /api/commands/import_draft.get': (call) => ok(READY({ source: { exportName: 'export-2', manifestSha256: null, seal: call.body?.checkSeal === true ? 'missing' : 'unchecked', sealProblems: [] } })) }));
    renderApp('/settings/import');
    expect(await screen.findByText(/Dieser Export hat kein Manifest/u)).toBeInTheDocument();
  });
});

describe('import: foreign currency question (ADR-0041)', () => {
  const needed = (value: 'as_booked' | 'marie' | null) => () =>
    ok(READY({ scope: { cutoverDate: '2026-11-30', closedThroughYear: 2025, closedThroughChosen: true, assumeBaseCurrency: false, foreignCurrencyOpenYears: value, foreignCurrencyNeeded: true } }));

  it('is not shown when the export holds no such vouchers', async () => {
    mockApi(routes({ 'POST /api/commands/import_draft.get': () => ok(READY()) }));
    renderApp('/settings/import?step=scope');
    await screen.findByTestId('import-scope-form');
    expect(screen.queryByTestId('import-foreign-currency')).not.toBeInTheDocument();
  });

  it('offers two options without a preselection and saves the choice at once', async () => {
    const api = mockApi(routes({ 'POST /api/commands/import_draft.get': needed(null), 'POST /api/commands/import_draft.set_foreign_currency': () => ok({ foreignCurrencyOpenYears: 'marie', version: 5 }) }));
    const user = userEvent.setup();
    renderApp('/settings/import?step=scope');
    const group = await screen.findByTestId('import-foreign-currency');
    const radios = within(group).getAllByRole('radio');
    expect(radios).toHaveLength(2);
    for (const radio of radios) expect(radio).not.toBeChecked();
    expect(within(group).getByText('Wie im alten System')).toBeInTheDocument();
    expect(within(group).getByText(/Bankspesen bleiben in beiden Fällen ein eigener Beleg/u)).toBeInTheDocument();
    expect(within(group).getByText('Bitte wählen Sie eine der beiden Möglichkeiten.')).toBeInTheDocument();
    await user.click(within(group).getByRole('radio', { name: /Nach den Regeln von MARIE/u }));
    await waitFor(() => expect(api.callsTo('POST /api/commands/import_draft.set_foreign_currency')).toHaveLength(1));
    expect(api.callsTo('POST /api/commands/import_draft.set_foreign_currency')[0]?.body).toEqual({ foreignCurrencyOpenYears: 'marie' });
  });

  it('shows a stored answer as chosen', async () => {
    mockApi(routes({ 'POST /api/commands/import_draft.get': needed('as_booked') }));
    renderApp('/settings/import?step=scope');
    const group = await screen.findByTestId('import-foreign-currency');
    expect(within(group).getByRole('radio', { name: /Wie im alten System/u })).toBeChecked();
    expect(within(group).queryByText('Bitte wählen Sie eine der beiden Möglichkeiten.')).not.toBeInTheDocument();
  });
});

describe('import: years', () => {
  const unchosen = () => ok(DRAFT({ source: { exportName: 'export-1', manifestSha256: 'a'.repeat(64), seal: 'ok', sealProblems: [] }, plan: { state: 'scope_missing', code: null } }));

  it('has no default for the closed year: the person must choose, and nothing is saved before', async () => {
    const api = mockApi(routes({ 'POST /api/commands/import_draft.get': unchosen, 'POST /api/commands/import_draft.set_scope': () => ok({ cutoverDate: '2026-11-30', closedThroughYear: 2025, assumeBaseCurrency: false, version: 4 }) }));
    const user = userEvent.setup();
    renderApp('/settings/import?step=scope');
    const form = await screen.findByTestId('import-scope-form');
    const radios = within(form).getAllByRole('radio');
    expect(radios).toHaveLength(2);
    for (const radio of radios) expect(radio).not.toBeChecked();
    expect(within(form).queryByRole('textbox', { name: /^Jahr/u })).not.toBeInTheDocument();
    expect(screen.getByText('Ein abgeschlossenes Jahr lässt sich nie wieder öffnen')).toBeInTheDocument();

    await user.type(within(form).getByRole('textbox', { name: /Umstiegsdatum/u }), '30.11.2026');
    await user.click(within(form).getByRole('button', { name: 'Jahre speichern' }));
    expect(await within(form).findByText('Wählen Sie, ob ein Jahr abgeschlossen ist.')).toBeInTheDocument();
    expect(api.callsTo('POST /api/commands/import_draft.set_scope')).toHaveLength(0);

    await user.click(within(form).getByRole('radio', { name: /Bis zu diesem Jahr/u }));
    await user.click(within(form).getByRole('button', { name: 'Jahre speichern' }));
    expect(await within(form).findByText('Geben Sie ein Jahr mit vier Ziffern ein.')).toBeInTheDocument();
    await user.type(within(form).getByRole('textbox', { name: /^Jahr/u }), '2025');
    await user.click(within(form).getByRole('button', { name: 'Jahre speichern' }));
    await waitFor(() => expect(api.callsTo('POST /api/commands/import_draft.set_scope')).toHaveLength(1));
    expect(api.callsTo('POST /api/commands/import_draft.set_scope')[0]?.body).toEqual({ cutoverDate: '2026-11-30', closedThroughYear: 2025, assumeBaseCurrency: false });
  });

  it('can say that no year is closed, as an explicit choice', async () => {
    const api = mockApi(routes({ 'POST /api/commands/import_draft.get': unchosen, 'POST /api/commands/import_draft.set_scope': () => ok({ cutoverDate: '2026-11-30', closedThroughYear: null, assumeBaseCurrency: true, version: 4 }) }));
    const user = userEvent.setup();
    renderApp('/settings/import?step=scope');
    const form = await screen.findByTestId('import-scope-form');
    await user.type(within(form).getByRole('textbox', { name: /Umstiegsdatum/u }), '30.11.2026');
    await user.click(within(form).getByRole('radio', { name: /Kein Jahr ist abgeschlossen/u }));
    await user.click(within(form).getByRole('checkbox', { name: /ohne Währungsangabe/u }));
    await user.click(within(form).getByRole('button', { name: 'Jahre speichern' }));
    await waitFor(() => expect(api.callsTo('POST /api/commands/import_draft.set_scope')).toHaveLength(1));
    expect(api.callsTo('POST /api/commands/import_draft.set_scope')[0]?.body).toEqual({ cutoverDate: '2026-11-30', closedThroughYear: null, assumeBaseCurrency: true });
  });

  it('shows the counts per year of the saved choice', async () => {
    mockApi(routes());
    renderApp('/settings/import?step=scope');
    const table = await screen.findByRole('table', { name: 'Zahlen je Jahr' });
    const rows = within(table).getAllByRole('row').slice(1);
    expect(rows).toHaveLength(2);
    expect(within(rows[0] as HTMLElement).getByText('wird abgeschlossen importiert')).toBeInTheDocument();
    expect(within(rows[1] as HTMLElement).getByText('bleibt offen, noch nicht importiert')).toBeInTheDocument();
  });

  it('is read-only without import:write', async () => {
    mockApi(routes({}, ['ledger:read', 'import:read']));
    renderApp('/settings/import?step=scope');
    const form = await screen.findByTestId('import-scope-form');
    expect(screen.getByText('Sie dürfen den Import ansehen, aber nichts ändern oder starten.')).toBeInTheDocument();
    expect(within(form).queryByRole('button', { name: 'Jahre speichern' })).not.toBeInTheDocument();
    for (const radio of within(form).getAllByRole('radio')) expect(radio).toBeDisabled();
    expect(within(form).getByRole('textbox', { name: /Umstiegsdatum/u })).toHaveAttribute('readonly');
  });
});

describe('import: report', () => {
  it('shows the counts and sorts the notes into groups by what the person does', async () => {
    mockApi(routes());
    renderApp('/settings/import?step=report');
    const know = await screen.findByRole('heading', { name: 'Was Sie wissen sollten', level: 3 });
    expect(know).toBeInTheDocument();
    expect(screen.getByText('Konten der Bank und Kasse')).toBeInTheDocument();
    expect(screen.getByRole('table', { name: 'Zahlen je Jahr' })).toBeInTheDocument();
    expect(screen.queryByRole('table', { name: 'Hinweise nach Grund' })).not.toBeInTheDocument();
    expect(screen.queryByText('Belege ohne Entscheidung')).not.toBeInTheDocument();

    const todo = screen.getByTestId('import-problems-todo');
    expect(within(todo).getByRole('heading', { name: 'Das können Sie noch ändern', level: 4 })).toBeInTheDocument();
    expect(within(todo).getByText(/1 Datei: Es gibt noch keine Zuordnung der Bankkonten/u)).toBeInTheDocument();
    expect(within(todo).getByRole('link', { name: 'Zum Schritt „Bankkonten“' })).toHaveAttribute('href', expect.stringContaining('step=bank'));

    const skipped = screen.getByTestId('import-problems-skipped');
    expect(within(skipped).getByRole('heading', { name: 'Kommt nicht mit', level: 4 })).toBeInTheDocument();
    expect(within(skipped).getByText(/2 Belege: Das Dokument ist nicht in Euro/u)).toBeInTheDocument();
    expect(within(skipped).getByRole('link', { name: 'Belege einzeln ansehen' })).toHaveAttribute('href', expect.stringContaining('step=exceptions'));

    // rows of a group: highest count first, a code without a sentence is shown as it is
    const flagged = screen.getByTestId('import-problems-flagged');
    const rows = within(flagged).getAllByRole('listitem');
    expect(rows).toHaveLength(2);
    expect(rows[0]).toHaveTextContent('5 Belege: Der Beleg ist teils in einem abgeschlossenen Jahr bezahlt');
    expect(rows[1]).toHaveTextContent('1 Ausgangsrechnung: brand_new_reason_code');

    // facts are folded away
    const info = screen.getByTestId('import-problems-info');
    expect(info).not.toHaveAttribute('open');
    expect(within(info).getByText('Nichts zu tun.')).toBeInTheDocument();
    expect(within(info).getByText(/3 Angebote: Ein Angebotsentwurf/u)).toBeInTheDocument();
  });

  it('shows the raw codes only when asked for', async () => {
    mockApi(routes());
    const user = userEvent.setup();
    renderApp('/settings/import?step=report');
    const skipped = await screen.findByTestId('import-problems-skipped');
    expect(within(skipped).queryByText('currency_foreign')).not.toBeInTheDocument();
    await user.click(screen.getByRole('checkbox', { name: 'Codes anzeigen' }));
    expect(within(skipped).getByText('currency_foreign')).toBeInTheDocument();
  });

  it('leaves out a group without rows and says so when there is no note at all', async () => {
    mockApi(routes({ 'POST /api/commands/import_draft.preview': () => ok(PREVIEW({ report: REPORT({ problems: [{ reason: 'currency_foreign', kind: 'voucher', count: 2, disposition: 'skipped' }] }) })) }));
    renderApp('/settings/import?step=report');
    expect(await screen.findByTestId('import-problems-skipped')).toBeInTheDocument();
    expect(screen.queryByTestId('import-problems-todo')).not.toBeInTheDocument();
    expect(screen.queryByTestId('import-problems-flagged')).not.toBeInTheDocument();
    expect(screen.queryByTestId('import-problems-info')).not.toBeInTheDocument();
  });

  it('says there are no notes when the report has none', async () => {
    mockApi(routes({ 'POST /api/commands/import_draft.preview': () => ok(PREVIEW({ report: REPORT({ problems: [] }) })) }));
    renderApp('/settings/import?step=report');
    expect(await screen.findByText('Keine Hinweise.')).toBeInTheDocument();
  });

  it('says at the top that the import can start when nothing holds it back', async () => {
    mockApi(routes());
    renderApp('/settings/import?step=report');
    expect(await screen.findByText('Der Import kann so starten.')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Weiter zu „Import starten“' })).toHaveAttribute('href', expect.stringContaining('step=run'));
    expect(screen.queryByText('Vor dem Import noch zu tun')).not.toBeInTheDocument();
  });

  it('lists what holds the import back, each with the step that solves it', async () => {
    mockApi(
      routes({
        'POST /api/commands/import_draft.get': () => ok(READY({ undecided: 3, mappings: { bank: MAPPING('incomplete'), account: MAPPING('unchecked'), invoice: MAPPING('incomplete') } })),
        'POST /api/commands/import_draft.preview': () => ok(PREVIEW({ report: REPORT({ blockingTaxYears: [2025] }) })),
      }),
    );
    renderApp('/settings/import?step=report');
    const blockers = await screen.findByTestId('import-report-blockers');
    expect(screen.getByText('Vor dem Import noch zu tun')).toBeInTheDocument();
    expect(screen.queryByText('Der Import kann so starten.')).not.toBeInTheDocument();
    expect(within(blockers).getAllByRole('listitem')).toHaveLength(5);
    expect(within(blockers).getByText(/Für 3 Belege, die nicht übernommen werden, fehlt noch eine Entscheidung/u)).toBeInTheDocument();
    const steps = within(blockers).getAllByRole('link').map((link) => /step=(\w+)/u.exec(link.getAttribute('href') ?? '')?.[1]);
    expect(steps).toEqual(['bank', 'accounts', 'invoices', 'exceptions', 'start']);
  });

  it('says what is missing while there is no plan', async () => {
    mockApi(routes({ 'POST /api/commands/import_draft.get': () => ok(DRAFT()) }));
    renderApp('/settings/import?step=report');
    expect(await screen.findByText('Der Bericht braucht noch Angaben')).toBeInTheDocument();
    expect(screen.getByText('Wählen Sie zuerst den Export.')).toBeInTheDocument();
  });
});

describe('import: run', () => {
  it('lists what blocks the run and keeps the button disabled', async () => {
    mockApi(routes({ 'POST /api/commands/import_draft.get': () => ok(READY({ undecided: 3, mappings: { bank: MAPPING('incomplete'), account: MAPPING('ok'), invoice: MAPPING() } })) }));
    renderApp('/settings/import?step=run');
    const form = await screen.findByTestId('import-run-form');
    expect(within(form).getByText('Die Zuordnung „Bankkonten“ ist unvollständig.')).toBeInTheDocument();
    expect(within(form).getByText(/Für 3 Belege, die nicht übernommen werden, fehlt noch eine Entscheidung/u)).toBeInTheDocument();
    expect(within(form).getByTestId('import-start')).toBeDisabled();
  });

  it('starts only after the last closed year is typed, then polls the progress', async () => {
    let started = false;
    const api = mockApi(
      routes({
        'POST /api/commands/import_draft.start_run': () => {
          started = true;
          return ok({ started: true });
        },
        'POST /api/commands/import_draft.run_status': () => ok(started ? { ...IDLE, state: 'running', origin: 'memory', startedAt: '2026-12-01T09:00:00.000Z', progress: ['years: 2024 closed'] } : IDLE),
      }),
    );
    const user = userEvent.setup();
    renderApp('/settings/import?step=run');
    const form = await screen.findByTestId('import-run-form');
    const button = within(form).getByTestId('import-start');
    expect(within(form).getByText('Nichts hält den Start auf.')).toBeInTheDocument();
    expect(button).toBeDisabled();
    const field = within(form).getByRole('textbox', { name: 'Letztes abgeschlossenes Jahr zur Bestätigung' });
    await user.type(field, '2024');
    expect(button).toBeDisabled();
    await user.clear(field);
    await user.type(field, '2025');
    expect(button).toBeEnabled();
    await user.click(button);
    await waitFor(() => expect(api.callsTo('POST /api/commands/import_draft.start_run')).toHaveLength(1));
    expect(api.callsTo('POST /api/commands/import_draft.start_run')[0]?.body).toEqual({ confirmClosedThroughYear: 2025 });
    const progress = await screen.findByTestId('import-progress');
    expect(within(progress).getByText('years: 2024 closed')).toBeInTheDocument();
    expect(screen.queryByTestId('import-run-form')).not.toBeInTheDocument();
  });

  it('asks for the confirmation "no closed year" when none is closed, and for the missing manifest', async () => {
    const api = mockApi(
      routes({
        'POST /api/commands/import_draft.get': () => ok(READY({ scope: { cutoverDate: '2026-11-30', closedThroughYear: null, closedThroughChosen: true, assumeBaseCurrency: false } })),
        'POST /api/commands/import_draft.preview': () => ok(PREVIEW({ seal: 'missing' })),
        'POST /api/commands/import_draft.start_run': () => ok({ started: true }),
      }),
    );
    const user = userEvent.setup();
    renderApp('/settings/import?step=run');
    const form = await screen.findByTestId('import-run-form');
    const start = within(form).getByTestId('import-start');
    await user.click(await within(form).findByRole('checkbox', { name: 'Ich bestätige: Es wird kein Jahr als abgeschlossen importiert.' }));
    expect(start).toBeDisabled();
    await user.click(within(form).getByRole('checkbox', { name: /kein Manifest hat/u }));
    expect(start).toBeEnabled();
    await user.click(start);
    await waitFor(() => expect(api.callsTo('POST /api/commands/import_draft.start_run')).toHaveLength(1));
    expect(api.callsTo('POST /api/commands/import_draft.start_run')[0]?.body).toEqual({ confirmClosedThroughYear: null, allowUnsealed: true });
  });

  it('shows a refusal of the start in plain words', async () => {
    mockApi(
      routes({
        'POST /api/commands/import_draft.start_run': () => fail(409, 'domain_error', 'Documents are undecided.', { code: 'import_run_undecided' }),
      }),
    );
    const user = userEvent.setup();
    renderApp('/settings/import?step=run');
    const form = await screen.findByTestId('import-run-form');
    await user.type(within(form).getByRole('textbox', { name: 'Letztes abgeschlossenes Jahr zur Bestätigung' }), '2025');
    await user.click(within(form).getByTestId('import-start'));
    expect(await screen.findByText(/Für einige Belege, die nicht importiert werden, fehlt noch eine Entscheidung/u)).toBeInTheDocument();
  });

  it('cannot be started without import:write', async () => {
    mockApi(routes({}, ['ledger:read', 'import:read']));
    renderApp('/settings/import?step=run');
    await screen.findByText('Nichts hält den Start auf.');
    expect(screen.queryByTestId('import-start')).not.toBeInTheDocument();
    expect(screen.queryByRole('textbox', { name: 'Letztes abgeschlossenes Jahr zur Bestätigung' })).not.toBeInTheDocument();
  });

  it('explains the state after a restart of the server', async () => {
    mockApi(routes({ 'POST /api/commands/import_draft.run_status': () => ok({ ...IDLE, state: 'unknown_after_restart', origin: 'database', run: { id: 'r-1', status: 'running', cutoverDate: '2026-11-30', closedThroughYear: 2025, startedAt: '2026-12-01T09:00:00.000Z', finishedAt: null, counts: { receipts: 4 } } }) }));
    renderApp('/settings/import?step=run');
    expect(await screen.findByText('Der Stand des Imports ist nach einem Neustart unklar')).toBeInTheDocument();
    expect(screen.getByText(/Starten Sie den Import erneut/u)).toBeInTheDocument();
  });

  it('shows the result of a finished run, and the code of a failed one', async () => {
    const applied = REPORT({ mode: 'applied', applied: { status: 'completed', accounts: { created: 5, existing: 0 }, receipts: { created: 31, existing: 0 }, entries: { created: 33, existing: 0 }, contacts: { created: 7, existing: 0 }, yearsClosed: [2024, 2025], yearsLeftOpen: [] } });
    const api = mockApi(routes({ 'POST /api/commands/import_draft.run_status': () => ok({ ...IDLE, state: 'finished', origin: 'memory', startedAt: '2026-12-01T09:00:00.000Z', finishedAt: '2026-12-01T09:02:00.000Z', report: applied }) }));
    const first = renderApp('/settings/import?step=run');
    expect(await screen.findByText('Der Import ist abgeschlossen')).toBeInTheDocument();
    expect(screen.getByText('31 neu, 0 schon vorhanden')).toBeInTheDocument();
    expect(screen.getByText('2024, 2025')).toBeInTheDocument();
    first.unmount();

    api.on('POST /api/commands/import_draft.run_status', () => ok({ ...IDLE, state: 'failed', origin: 'memory', failure: { code: 'import_run_busy', message: null } }));
    renderApp('/settings/import?step=run');
    expect(await screen.findByText('Der Import ist fehlgeschlagen')).toBeInTheDocument();
    expect(screen.getByText('Fehlercode: import_run_busy')).toBeInTheDocument();
  });

  it('lists the bank accounts with an IBAN after a finished run, each with the connection entry', async () => {
    const account = (id: string, name: string, iban: string | null, seamDate: string | null) => ({ id, name, iban, currency: 'EUR', ledgerAccountId: 'a-bank', startDate: '2026-01-01', seamDate, csvMapping: null, active: true, createdAt: '2026-01-02T08:00:00.000Z' });
    const applied = REPORT({ mode: 'applied', applied: { status: 'completed', accounts: { created: 5, existing: 0 }, receipts: { created: 31, existing: 0 }, entries: { created: 33, existing: 0 }, contacts: { created: 7, existing: 0 }, yearsClosed: [2024, 2025], yearsLeftOpen: [] } });
    const api = mockApi(
      routes(
        {
          'POST /api/commands/import_draft.run_status': () => ok({ ...IDLE, state: 'finished', origin: 'memory', startedAt: '2026-12-01T09:00:00.000Z', finishedAt: '2026-12-01T09:02:00.000Z', report: applied }),
          'POST /api/commands/bank_account.list': () => ok({ bankAccounts: [account('ba-1', 'Girokonto', 'AT611904300234573201', '2026-11-30'), account('ba-2', 'Kasse', null, null)] }),
          'POST /api/commands/bank_connection.list': () => ok({ available: false, accounts: [] }),
          'POST /api/commands/bank_statement.list': () => ok({ statements: [] }),
        },
        [...SCOPES, 'bank:read', 'bank:write', 'bank_fetch_key:read'],
      ),
    );
    renderApp('/settings/import?step=run');
    const section = await screen.findByTestId('import-connect-banks');
    expect(within(section).getByText('Das ist freiwillig. Der Import ruft die Bank nie selbst ab.')).toBeInTheDocument();
    const rows = within(section).getAllByTestId('import-connect-bank');
    expect(rows).toHaveLength(1);
    expect(rows[0]).toHaveTextContent('Girokonto');
    expect(rows[0]).toHaveTextContent('AT61 1904 3002 3457 3201');
    expect(rows[0]).toHaveTextContent('30.11.2026');
    expect(await within(rows[0] as HTMLElement).findByRole('link', { name: 'Bankabruf einrichten' })).toHaveAttribute('href', '/settings/bank-fetch?back=import');
    expect(api.callsTo('POST /api/commands/bank_connection.start')).toHaveLength(0);
  });

  it('shows no bank section before a run is finished', async () => {
    mockApi(routes());
    renderApp('/settings/import?step=run');
    await screen.findByTestId('import-run-form');
    expect(screen.queryByTestId('import-connect-banks')).not.toBeInTheDocument();
  });

  it('invalidates cached command queries when a running import completes', async () => {
    const applied = REPORT({ mode: 'applied', applied: { status: 'completed', accounts: { created: 2, existing: 0 }, receipts: { created: 3, existing: 0 }, entries: { created: 3, existing: 0 }, contacts: { created: 1, existing: 0 }, yearsClosed: [2025], yearsLeftOpen: [] } });
    let finished = false;
    const api = mockApi(
      routes({
        'POST /api/commands/import_draft.run_status': () =>
          ok(
            finished
              ? { ...IDLE, state: 'finished', origin: 'memory', startedAt: '2026-12-01T09:00:00.000Z', finishedAt: '2026-12-01T09:02:00.000Z', report: applied }
              : { ...IDLE, state: 'running', origin: 'memory', startedAt: '2026-12-01T09:00:00.000Z', progress: ['running'] },
          ),
      }),
    );
    const { queryClient } = renderApp('/settings/import?step=run');
    queryClient.setQueryData(['command', 'journal.list', {}], { entries: [], nextAfterId: null });
    queryClient.setQueryData(['command', 'receipt.list', {}], { receipts: [] });
    queryClient.setQueryData(['command', 'account.list', {}], { accounts: [] });
    expect(await screen.findByTestId('import-progress')).toBeInTheDocument();
    const draftCallsBefore = api.callsTo('POST /api/commands/import_draft.get').length;

    finished = true;
    await queryClient.invalidateQueries({ queryKey: ['command', 'import_draft.run_status'] });
    expect(await screen.findByText('Der Import ist abgeschlossen')).toBeInTheDocument();
    await waitFor(() => {
      expect(queryClient.getQueryState(['command', 'journal.list', {}])?.isInvalidated).toBe(true);
      expect(queryClient.getQueryState(['command', 'receipt.list', {}])?.isInvalidated).toBe(true);
      expect(queryClient.getQueryState(['command', 'account.list', {}])?.isInvalidated).toBe(true);
      expect(api.callsTo('POST /api/commands/import_draft.get').length).toBeGreaterThan(draftCallsBefore);
    });
  });
});

describe('import: start (tax profile)', () => {
  const OPTIONS = {
    country: 'AT',
    knowledgeFrom: '2026-01-01',
    knowledgeUntil: '2027-12-31',
    schemes: [
      { key: 'AT:standard', chargesVat: true, mayDeductInputVat: true, forcedProfitVatTreatment: null, defaults: { vatBasis: 'cash', vatFilingFrequency: 'monthly', profitMethod: 'cash_basis', profitVatTreatment: 'net' } },
    ],
  };
  const startRoutes = (overrides: Record<string, Handler> = {}) => routes(overrides, [...SCOPES, 'ledger:write']);
  // The move was chosen: the shell does not send a person without a tax profile to the first question.
  const NONE = {
    'POST /api/commands/tax_profile.list': () => ok({ periods: [] }),
    'POST /api/commands/setup.get': () => ok({ ...SETUP_DISMISSED, origin: 'sevdesk', taxProfile: false }),
  };

  it('shows the existing profile without a form, and the years it leaves open', async () => {
    mockApi(startRoutes({ 'POST /api/commands/import_draft.preview': () => ok(PREVIEW({ report: REPORT({ blockingTaxYears: [2025] }) })) }));
    renderApp('/settings/import?step=start');
    expect(await screen.findByRole('heading', { name: 'Steuerprofil', level: 2 })).toBeInTheDocument();
    expect((await screen.findAllByText('01.01.2026')).length).toBeGreaterThan(0);
    expect(screen.getByText('Regelbesteuerung')).toBeInTheDocument();
    expect(await screen.findByText(/Für 2025 gilt kein Steuerprofil/u)).toBeInTheDocument();
    expect(screen.queryByLabelText('Gilt ab')).not.toBeInTheDocument();
  });

  it('says that source and years come first while there is no plan', async () => {
    mockApi(startRoutes({ ...NONE, 'POST /api/commands/import_draft.get': () => ok(DRAFT()) }));
    renderApp('/settings/import?step=start');
    expect(await screen.findByText(/Zuerst brauchen Quelle und Jahre/u)).toBeInTheDocument();
    expect(screen.queryByLabelText('Gilt ab')).not.toBeInTheDocument();
  });

  it('offers the form with the date proposed from the export, and creates chart and profile', async () => {
    const api = mockApi(
      startRoutes({
        ...NONE,
        'POST /api/commands/tax_profile.options': () => ok(OPTIONS),
        'POST /api/commands/chart.install_country_template': () => ok({ created: 1, existing: 0 }),
        'POST /api/commands/tax_profile.set': () => ok({ id: 'p' }),
        'POST /api/commands/import_draft.preview': () => ok(PREVIEW({ startDate: { proposed: '2026-01-01', latest: '2026-01-01' } })),
      }),
    );
    const user = userEvent.setup();
    renderApp('/settings/import?step=start');
    const date = await screen.findByLabelText('Gilt ab');
    expect(date).toHaveValue('01.01.2026');
    expect(screen.getByText(/lassen sich später nur durch eine neue Periode ändern/u)).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Steuerprofil anlegen' }));
    await waitFor(() => expect(api.callsTo('POST /api/commands/tax_profile.set')).toHaveLength(1));
    expect(api.callsTo('POST /api/commands/tax_profile.set')[0]?.body).toMatchObject({ validFrom: '2026-01-01', vatScheme: 'AT:standard' });
  });

  it('refuses a date after the latest one the import accepts, and says why', async () => {
    const api = mockApi(
      startRoutes({
        ...NONE,
        'POST /api/commands/tax_profile.options': () => ok(OPTIONS),
        'POST /api/commands/import_draft.preview': () => ok(PREVIEW({ startDate: { proposed: '2026-01-01', latest: '2026-01-01' } })),
      }),
    );
    const user = userEvent.setup();
    renderApp('/settings/import?step=start');
    const date = await screen.findByLabelText('Gilt ab');
    await user.clear(date);
    await user.type(date, '2026-06-01');
    await user.click(screen.getByRole('button', { name: 'Steuerprofil anlegen' }));
    expect(await screen.findByText(/Der Import bucht Zahlungen ab 01\.01\.2026\. Ein späterer Beginn ließe sich nachher nicht mehr korrigieren/u)).toBeInTheDocument();
    expect(api.callsTo('POST /api/commands/tax_profile.set')).toHaveLength(0);
  });

  it('is where the run step sends a person whose years have no tax profile', async () => {
    mockApi(startRoutes({ ...NONE, 'POST /api/commands/import_draft.preview': () => ok(PREVIEW({ report: REPORT({ blockingTaxYears: [2025, 2026] }) })) }));
    renderApp('/settings/import?step=run');
    const form = await screen.findByTestId('import-run-form');
    const link = await within(form).findByRole('link', { name: 'Steuerprofil festlegen' });
    expect(link).toHaveAttribute('href', '/settings/import?step=start');
  });
});
