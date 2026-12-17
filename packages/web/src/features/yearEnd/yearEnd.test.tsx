import { screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { mockApi, ok, sessionView, signedInRoutes, type Handler } from '../../test/mockApi';
import { renderApp } from '../../test/render';
import { categoryChoices, defaultReportYear, shownLines, type LedgerAccount, type Report } from './yearEndModel';

afterEach(() => vi.unstubAllGlobals());

const pair = (amount: number, previousAmount = 0) => ({ amount, previousAmount });
const line = (lineKey: string, section: string, de: string, extra: Record<string, unknown> = {}) => ({
  lineKey, section, labels: { 'de-AT': de, en: `${de} (en)` }, kept: true, mandatory: ['9040', '9050'].includes(lineKey), vatPresentation: ['9093', '9233'].includes(lineKey), source: { citation: 'E 2', url: 'https://example.test' }, amount: 0, previousAmount: 0, accounts: [], ...extra,
});

const REPORT = (extra: Partial<Record<keyof Report, unknown>> = {}): Report =>
  ({
    year: 2026,
    currency: 'EUR',
    form: { key: 'AT:E1a', version: '2026', status: 'assumed', assumedFrom: '2025', filingPortal: null, usualCategories: { income: 'AT:ea.revenue_other', expense: 'AT:ea.other_expenses' } },
    profitVatTreatment: 'gross',
    lines: [
      line('9040', 'income', 'Erlöse ohne Mitteilung', { amount: 100_000, previousAmount: 60_000, accounts: [{ accountId: 'a-rev', name: 'Erlöse aus Leistungen', part: 'category', amount: 100_000, previousAmount: 60_000 }] }),
      line('9050', 'income', 'Erlöse mit Mitteilung'),
      line('9200', 'expense', 'Werbe- und Repräsentationsaufwand', { amount: 4_000, accounts: [{ accountId: 'a-host', name: 'Bewirtung', part: 'category', amount: 4_000, previousAmount: 0 }] }),
      line('9230', 'expense', 'Übrige Betriebsausgaben', { amount: 10_000, accounts: [{ accountId: 'a-own', name: 'Eigenes Konto', part: 'category', amount: 10_000, previousAmount: 0 }] }),
      line('9280', 'correction', 'Korrekturen zu 9200', { amount: 2_000, accounts: [{ accountId: 'a-host', name: 'Bewirtung', part: 'non_deductible_share', amount: 2_000, previousAmount: 0 }] }),
      line('9221', 'allowance', 'Grundfreibetrag'),
      line('9275', 'expense', 'Arbeitszimmer', { kept: false }),
    ],
    unassigned: [{ accountId: 'a-new', name: 'Mein Konto', kind: 'expense', origin: 'native', archived: false, amount: 5_000, previousAmount: 0 }],
    vat: [],
    totals: { income: pair(100_000, 60_000), expenses: pair(14_000), result: pair(86_000, 60_000), corrections: pair(2_000), resultAfterCorrections: pair(88_000, 60_000) },
    plannedDepreciation: { amount: 30_000, assets: 2 },
    allowanceProposal: { lineKey: '9221', amount: 13_200 },
    notes: ['figures_for_typing', 'form_assumed', 'planned_depreciation', 'non_deductible_input_tax_in_vat_paid', 'unassigned_accounts'],
    ...extra,
  }) as Report;

const account = (id: string, key: string, kind: string, templateKey: string | null, extra: Record<string, unknown> = {}) => ({
  id, key, name: key, kind, active: true, templateKey, systemRole: null, defaultTaxCode: null, deductibleBp: 10000, visibleInSimpleMode: true, parentId: null, imported: false, reportsAs: null, ...extra,
});
const ACCOUNTS = [
  account('a-rev', 'Erlöse aus Leistungen', 'income', 'AT:ea.revenue_services'),
  account('a-oi', 'Sonstige Betriebseinnahmen', 'income', 'AT:ea.revenue_other'),
  account('a-b', 'Bewirtung von Geschäftspartnern', 'expense', 'AT:ea.hospitality'),
  account('a-o', 'Sonstige Betriebsausgaben', 'expense', 'AT:ea.other_expenses'),
  account('a-s', 'Software und Online-Dienste', 'expense', 'AT:ea.software_subscriptions'),
  account('a-new', 'Mein Konto', 'expense', null),
  account('a-own', 'Eigenes Konto', 'expense', null, { reportsAs: 'AT:ea.other_expenses' }),
] as unknown as LedgerAccount[];

const LEDGER = (count = 1, nextCursor: string | null = null) => ({
  lines: Array.from({ length: count }, (_, index) => ({
    entryId: `e-${index}`, entryDate: '2026-03-10', sequenceNo: index + 1, description: `Buchung ${index + 1}`, accountId: 'a-rev', accountName: 'Erlöse aus Leistungen', amount: 100_000, part: 'category',
    sourceType: 'receipt', sourceId: 'r-1', receiptId: index === 0 ? 'r-1' : null, documentId: index === 1 ? 'd-1' : null,
  })),
  nextCursor,
  total: { count: 3, amount: 100_000 },
});

function routes(overrides: Record<string, Handler> = {}, report: Report = REPORT()) {
  return signedInRoutes({
    'POST /api/commands/annual_report.get': () => ok(report),
    'POST /api/commands/account.list': () => ok({ accounts: ACCOUNTS }),
    'POST /api/commands/annual_report.lines': () => ok(LEDGER()),
    'POST /api/commands/fiscal_year.list': () => ok({ years: [] }),
    ...overrides,
  });
}

describe('the model', () => {
  it('opens on the previous year until 30 June', () => {
    expect(defaultReportYear(new Date(2027, 5, 30))).toBe(2026);
    expect(defaultReportYear(new Date(2027, 6, 1))).toBe(2027);
    expect(defaultReportYear(new Date(2027, 0, 5))).toBe(2026);
  });

  it('offers the categories of the kind, the usual one first', () => {
    const income = categoryChoices(ACCOUNTS, 'income', 'AT:ea.revenue_other').map((choice) => choice.key);
    expect(income).toEqual(['AT:ea.revenue_other', 'AT:ea.revenue_services']);
    const expense = categoryChoices(ACCOUNTS, 'expense', 'AT:ea.other_expenses');
    expect(expense[0]).toMatchObject({ key: 'AT:ea.other_expenses', usual: true });
    expect(expense.map((choice) => choice.key)).not.toContain('AT:ea.revenue_other');
  });

  it('shows the kept lines of a section only', () => {
    expect(shownLines(REPORT(), 'expense').map((entry) => entry.lineKey)).toEqual(['9200', '9230']);
  });
});

describe('the page Jahresabschluss', () => {
  it('is in the navigation, asks for the year and shows the lines with amount, previous year and difference', async () => {
    const api = mockApi(routes());
    renderApp('/year-end?year=2026');
    const nav = await screen.findByRole('navigation', { name: 'Hauptnavigation' });
    expect(within(nav).getByRole('link', { name: 'Jahresabschluss' })).toBeInTheDocument();
    expect(await screen.findByRole('heading', { level: 1, name: 'Einnahmen-Ausgaben-Rechnung E 1a 2026' })).toBeInTheDocument();
    expect(api.callsTo('POST /api/commands/annual_report.get')[0]?.body).toEqual({ year: 2026 });
    const row = (await screen.findAllByTestId('report-line')).find((candidate) => candidate.getAttribute('data-line') === '9040') as HTMLElement;
    expect(row).toHaveTextContent('Erlöse ohne Mitteilung');
    expect(row).toHaveTextContent(/1\.000,00\s€/u);
    expect(row).toHaveTextContent(/600,00\s€/u);
    expect(row).toHaveTextContent(/400,00\s€/u);
    // The mandatory line stays, muted, with its hint.
    const mandatory = screen.getAllByTestId('report-line').find((candidate) => candidate.getAttribute('data-line') === '9050') as HTMLElement;
    expect(mandatory).toHaveTextContent('Pflichtfeld');
    // The sums, the result, the proposal.
    expect(screen.getByTestId('year-end-income-table-total')).toHaveTextContent(/1\.000,00\s€/u);
    expect(screen.getByTestId('year-end-after-table')).toHaveTextContent(/880,00\s€/u);
    expect(screen.getByTestId('allowance-amount')).toHaveTextContent(/132,00\s€/u);
    expect(screen.getByTestId('allowance')).toHaveTextContent('einmal pro Person und Jahr');
  });

  it('says what the notes say, with a link to the asset register for the planned depreciation', async () => {
    mockApi(routes());
    renderApp('/year-end?year=2026');
    const notes = await screen.findByTestId('year-end-notes');
    expect(notes).toHaveTextContent('MARIE übermittelt nichts an das Finanzamt');
    expect(notes).toHaveTextContent('noch nicht veröffentlicht');
    expect(notes).toHaveTextContent('Bruttomethode');
    expect(notes).toHaveTextContent('Vorsteuer aus Ausgaben, die Sie nicht abziehen dürfen');
    expect(notes).toHaveTextContent(/300,00\s€ \(2 Anlagen\)/u);
    expect(within(notes).getByRole('link', { name: 'Anlageverzeichnis 2026 öffnen' })).toHaveAttribute('href', '/assets?year=2026');
  });

  it('expands a line to its accounts and an account to its ledger lines with the links to receipt, invoice and entry', async () => {
    const lines = LEDGER(3);
    mockApi(routes({ 'POST /api/commands/annual_report.lines': () => ok(lines) }));
    const user = userEvent.setup();
    renderApp('/year-end?year=2026');
    const toggle = await screen.findByRole('button', { name: 'Erlöse ohne Mitteilung' });
    expect(toggle).toHaveAttribute('aria-expanded', 'false');
    await user.click(toggle);
    expect(toggle).toHaveAttribute('aria-expanded', 'true');
    const accountToggle = await screen.findByRole('button', { name: 'Erlöse aus Leistungen' });
    await user.click(accountToggle);
    const rows = await screen.findAllByTestId('ledger-line');
    expect(rows).toHaveLength(3);
    expect(within(rows[0] as HTMLElement).getByRole('link', { name: 'Beleg öffnen' })).toHaveAttribute('href', '/receipts/r-1');
    expect(within(rows[1] as HTMLElement).getByRole('link', { name: 'Rechnung öffnen' })).toHaveAttribute('href', '/invoices/d-1');
    expect(within(rows[2] as HTMLElement).getByRole('link', { name: 'Buchung öffnen' })).toHaveAttribute('href', '/journal/e-2');
  });

  it('loads more ledger lines with the cursor of the server', async () => {
    const api = mockApi(
      routes({
        'POST /api/commands/annual_report.lines': (call) => ok(call.body.cursor === undefined ? LEDGER(2, '2026-03-10:2:1') : { ...LEDGER(1), nextCursor: null }),
      }),
    );
    const user = userEvent.setup();
    renderApp('/year-end?year=2026');
    await user.click(await screen.findByRole('button', { name: 'Erlöse ohne Mitteilung' }));
    await user.click(await screen.findByRole('button', { name: 'Erlöse aus Leistungen' }));
    await user.click(await screen.findByRole('button', { name: 'Weitere laden' }));
    await vi.waitFor(() => expect(screen.getAllByTestId('ledger-line')).toHaveLength(3));
    expect(api.callsTo('POST /api/commands/annual_report.lines')[1]?.body).toMatchObject({ year: 2026, accountId: 'a-rev', cursor: '2026-03-10:2:1' });
  });

  it('shows what is in no line and assigns an own account to a category, then reads the report again', async () => {
    let assigned = false;
    const api = mockApi(
      routes({
        'POST /api/commands/annual_report.get': () => ok(assigned ? REPORT({ unassigned: [], notes: ['figures_for_typing'] }) : REPORT()),
        'POST /api/commands/account.set_report_category': () => {
          assigned = true;
          return ok({ accountId: 'a-new', reportsAs: 'AT:ea.other_expenses' });
        },
      }),
    );
    const user = userEvent.setup();
    renderApp('/year-end?year=2026');
    const block = await screen.findByTestId('unassigned');
    expect(block).toHaveTextContent('Mein Konto');
    const select = within(block).getByLabelText('Zählt als');
    const options = within(select).getAllByRole('option').map((option) => option.textContent);
    expect(options[0]).toBe('Bitte wählen');
    expect(options[1]).toBe('Sonstige Betriebsausgaben (übliche Wahl)');
    const button = within(block).getByRole('button', { name: 'Zuordnen: Mein Konto' });
    expect(button).toBeDisabled();
    await user.selectOptions(select, 'Sonstige Betriebsausgaben (übliche Wahl)');
    await user.click(button);
    expect(api.callsTo('POST /api/commands/account.set_report_category')[0]?.body).toEqual({ accountId: 'a-new', reportsAs: 'AT:ea.other_expenses' });
    await vi.waitFor(() => expect(screen.queryByTestId('unassigned')).not.toBeInTheDocument());
    expect(api.callsTo('POST /api/commands/annual_report.get').length).toBeGreaterThan(1);
  });

  it('shows "zählt als" for an assigned own account and takes the choice back', async () => {
    const api = mockApi(routes({ 'POST /api/commands/account.set_report_category': () => ok({ accountId: 'a-own', reportsAs: null }) }));
    const user = userEvent.setup();
    renderApp('/year-end?year=2026');
    const toggle = await screen.findByRole('button', { name: 'Übrige Betriebsausgaben' });
    await user.click(toggle);
    expect(await screen.findByTestId('counts-as')).toHaveTextContent('Zählt als Sonstige Betriebsausgaben');
    await user.click(screen.getByRole('button', { name: 'Zuordnung zurücknehmen: Eigenes Konto' }));
    expect(api.callsTo('POST /api/commands/account.set_report_category')[0]?.body).toEqual({ accountId: 'a-own', reportsAs: null });
  });

  it('offers no assignment without the right to post', async () => {
    mockApi(routes({ 'GET /api/auth/session': () => ok(sessionView({ scopes: ['ledger:read'] })) }));
    renderApp('/year-end?year=2026');
    const block = await screen.findByTestId('unassigned');
    expect(within(block).queryByLabelText('Zählt als')).not.toBeInTheDocument();
  });

  it('lists the lines MARIE does not keep in one closed block', async () => {
    mockApi(routes());
    renderApp('/year-end?year=2026');
    const block = await screen.findByTestId('not-kept');
    expect(block).not.toHaveAttribute('open');
    expect(block).toHaveTextContent('Nicht in MARIE geführt (1)');
    expect(block).toHaveTextContent('9275');
    expect(block).toHaveTextContent('Arbeitszimmer');
  });

  it('says plainly that a year has nothing', async () => {
    mockApi(routes({}, REPORT({ lines: [line('9040', 'income', 'Erlöse'), line('9050', 'income', 'Erlöse mit Mitteilung')], unassigned: [], plannedDepreciation: { amount: 0, assets: 0 }, notes: ['figures_for_typing'] })));
    renderApp('/year-end?year=2026');
    expect(await screen.findByTestId('year-end-empty')).toHaveTextContent('Für 2026 gibt es keine Buchungen');
  });

  it('puts every account under "In keiner Kennzahl" for a year without a form', async () => {
    mockApi(routes({}, REPORT({ form: null, lines: [], notes: ['figures_for_typing', 'no_form_for_year', 'unassigned_accounts'], allowanceProposal: null })));
    renderApp('/year-end?year=2026');
    expect(await screen.findByRole('heading', { level: 1, name: 'Einnahmen und Ausgaben 2026' })).toBeInTheDocument();
    expect(await screen.findByTestId('unassigned')).toBeInTheDocument();
    expect(screen.getByTestId('year-end-notes')).toHaveTextContent('kennt MARIE kein Formular E 1a');
    expect(screen.queryByTestId('year-end-income-table')).not.toBeInTheDocument();
  });

  it('downloads the report as PDF or CSV in the language of the screen', async () => {
    const create = vi.fn((_blob: Blob) => 'blob:test');
    vi.stubGlobal('URL', Object.assign(URL, { createObjectURL: create, revokeObjectURL: vi.fn() }));
    const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => undefined);
    const api = mockApi(routes({ 'POST /api/commands/annual_report.export': () => ok({ fileName: 'e1a-2026.csv', mimeType: 'text/csv', sha256: 'x', size: 3, contentBase64: btoa('a;b') }) }));
    const user = userEvent.setup();
    renderApp('/year-end?year=2026');
    const group = await screen.findByRole('group', { name: 'Bericht 2026 herunterladen' });
    expect(within(group).getByRole('button', { name: 'PDF' })).toBeInTheDocument();
    await user.click(within(group).getByRole('button', { name: 'CSV' }));
    await vi.waitFor(() => expect(create).toHaveBeenCalled());
    expect(api.callsTo('POST /api/commands/annual_report.export')[0]?.body).toEqual({ year: 2026, format: 'csv', locale: 'de' });
    expect(await (create.mock.calls[0]?.[0] as Blob).text()).toBe('a;b');
    click.mockRestore();
  });

  it('has the report and the closing of the year in the local navigation, both with the chosen year', async () => {
    mockApi(routes());
    renderApp('/year-end?year=2026');
    const tabs = await screen.findByRole('navigation', { name: 'Bereiche des Jahresabschlusses' });
    expect(within(tabs).getAllByRole('link')).toHaveLength(2);
    expect(within(tabs).getByRole('link', { name: 'Bericht E 1a' })).toHaveAttribute('aria-current', 'page');
    expect(within(tabs).getByRole('link', { name: 'Jahr abschließen' })).toHaveAttribute('href', '/year-end/close?year=2026');
  });
});
