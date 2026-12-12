import { screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { fail, mockApi, ok, sessionView, signedInRoutes, type Handler } from '../../test/mockApi';
import { renderApp } from '../../test/render';

afterEach(() => vi.unstubAllGlobals());

const period = (number: number, extra: Record<string, unknown> = {}) => ({
  kind: 'month', year: 2026, number, from: `2026-${String(number).padStart(2, '0')}-01`, to: `2026-${String(number).padStart(2, '0')}-28`,
  dueDate: `2026-${String(number + 1).padStart(2, '0')}-28`, rows: 0, problems: 0, corrections: 0, ...extra,
});
const PERIODS = {
  year: 2026, available: true, reason: null, kind: 'month', frequency: 'monthly',
  periods: [period(1), period(2, { rows: 2 }), period(3, { rows: 1, problems: 2, corrections: 1 })],
};

const DOCUMENT = (extra: Record<string, unknown> = {}) => ({
  documentId: 'd-1', number: 'R-2026-001', type: 'invoice', issueDate: '2026-02-03', supplyDate: '2026-02-02', net: 123_456, taxCode: 'AT:vat.out_of_scope.eu_b2b_service', counts: true, cancelledBy: null, ...extra,
});
const ROW = (extra: Record<string, unknown> = {}) => ({
  vatId: 'DE123456789', kind: 'service', amount: 1234, exactAmount: 123_456, customerNames: ['Beispiel GmbH'], documents: [DOCUMENT(), DOCUMENT({ documentId: 'd-2', number: 'R-2026-002', net: 0 })], ...extra,
});
const STATEMENT = (extra: Record<string, unknown> = {}) => ({
  period: { kind: 'month', year: 2026, number: 2, from: '2026-02-01', to: '2026-02-28' },
  dueDate: '2026-03-31', formName: { 'de-AT': 'Zusammenfassende Meldung (ZM)', en: 'Recapitulative statement (ZM)' }, portal: { 'de-AT': 'FinanzOnline', en: 'FinanzOnline' }, currency: 'EUR',
  rows: [ROW(), ROW({ vatId: 'FR12345678901', kind: 'goods', amount: 500, exactAmount: 50_099, customerNames: ['Maison SARL'], documents: [DOCUMENT({ documentId: 'd-3', number: 'R-2026-003' })] })],
  problems: [], corrections: [],
  totals: { rows: 2, amount: 1734, exactAmount: 173_555, byKind: [] },
  notes: [{ code: 'figures_for_typing', documentIds: [] }], sources: [{ citation: 'Art. 21 UStG Anhang', url: 'https://www.ris.bka.gv.at/x', checkedOn: '2026-12-12', reviewedByTaxAdvisor: false }],
  ...extra,
});

function routes(overrides: Record<string, Handler> = {}) {
  return signedInRoutes({
    'GET /api/auth/session': () => ok(sessionView({ scopes: ['ledger:read'] })),
    'POST /api/commands/recapitulative_statement.periods': () => ok(PERIODS),
    'POST /api/commands/recapitulative_statement.get': () => ok(STATEMENT()),
    'POST /api/commands/vat_return.periods': () => ok({ year: 2026, kind: 'month', frequency: 'monthly', periods: [] }),
    'POST /api/commands/opening.overview': () => ok({ carryOverDate: null, currency: 'EUR', cash: null, bankAccounts: [], vatPeriods: [] }),
    ...overrides,
  });
}

describe('recapitulative statement: the periods of a year', () => {
  it('is reached from the VAT page and lists periods with rows, problems, corrections and an empty one in words', async () => {
    mockApi(routes());
    const user = userEvent.setup();
    renderApp('/vat?year=2026');
    await user.click(await screen.findByTestId('zm-link'));
    const table = await screen.findByRole('table', { name: 'Zeiträume der Zusammenfassenden Meldung' });
    const rows = within(table).getAllByRole('row').slice(1);
    expect(rows).toHaveLength(3);
    expect(within(rows[0] as HTMLElement).getByText('Nichts zu melden')).toBeInTheDocument();
    expect(within(rows[1] as HTMLElement).getByText('2 Zeilen')).toBeInTheDocument();
    expect(within(rows[2] as HTMLElement).getByText('2 Punkte zu klären')).toBeInTheDocument();
    expect(within(rows[2] as HTMLElement).getByText('1 frühere Meldung zu berichtigen')).toBeInTheDocument();
    expect(screen.getByTestId('zm-frequency')).toHaveTextContent('monatlich');
    expect(within(rows[1] as HTMLElement).getByRole('link', { name: 'Zusammenfassende Meldung Februar 2026 öffnen' })).toHaveAttribute('href', '/vat/zm/month/2026/2');
    expect(screen.getByRole('link', { name: '‹ Umsatzsteuer' })).toBeInTheDocument();
  });

  it('says in a plain sentence why a year is not available', async () => {
    mockApi(routes({ 'POST /api/commands/recapitulative_statement.periods': () => ok({ year: 2024, available: false, reason: 'outside_knowledge', kind: null, frequency: null, periods: [] }) }));
    renderApp('/vat/zm?year=2024');
    expect(await screen.findByTestId('zm-unavailable')).toHaveTextContent('kennt MARIE die Regeln');
    expect(screen.queryByRole('table')).not.toBeInTheDocument();
  });
});

describe('recapitulative statement: one period', () => {
  it('shows the head, the notes, the rows as they are typed and a total, and drills down to the invoices', async () => {
    mockApi(routes());
    const user = userEvent.setup();
    renderApp('/vat/zm/month/2026/2');
    await screen.findByTestId('zm-period-page');
    expect(screen.getByRole('heading', { level: 1 })).toHaveTextContent('Zusammenfassende Meldung Februar 2026');
    expect(screen.getByText(/Zusammenfassende Meldung \(ZM\) ·/u)).toBeInTheDocument();
    expect(screen.getByTestId('zm-note-figures_for_typing')).toHaveTextContent('zum Eintippen in FinanzOnline');
    expect(screen.getByText(/Cent werden abgeschnitten, nicht gerundet/u)).toBeInTheDocument();
    const rows = screen.getAllByTestId('zm-row');
    expect(rows).toHaveLength(2);
    expect(within(rows[0] as HTMLElement).getByTestId('zm-vat-id')).toHaveTextContent('DE123456789');
    expect(within(rows[0] as HTMLElement).getByText('Sonstige Leistung')).toBeInTheDocument();
    expect(within(rows[0] as HTMLElement).getByTestId('zm-amount')).toHaveTextContent('1234');
    expect(within(rows[1] as HTMLElement).getByText('Lieferung von Waren')).toBeInTheDocument();
    expect(screen.getByTestId('zm-total-amount')).toHaveTextContent('1734');
    const toggle = within(rows[0] as HTMLElement).getByRole('button', { name: /Rechnungen zu DE123456789/u });
    expect(toggle).toHaveAttribute('aria-expanded', 'false');
    expect(screen.queryByTestId('zm-documents')).not.toBeInTheDocument();
    toggle.focus();
    await user.keyboard('{Enter}');
    expect(toggle).toHaveAttribute('aria-expanded', 'true');
    const documents = screen.getByTestId('zm-documents');
    expect(within(documents).getByRole('link', { name: 'R-2026-001' })).toHaveAttribute('href', '/invoices/d-1');
    expect(within(documents).getByText(/Genaue Summe: 1\.234,56\s€\. Eingetippt wird 1234\./u)).toBeInTheDocument();
  });

  it('copies a VAT ID', async () => {
    mockApi(routes());
    const user = userEvent.setup();
    const writeText = vi.fn(() => Promise.resolve());
    Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true });
    renderApp('/vat/zm/month/2026/2');
    await user.click(await screen.findByRole('button', { name: 'UID DE123456789 kopieren' }));
    expect(writeText).toHaveBeenCalledWith('DE123456789');
    expect(await screen.findByText('Kopiert')).toBeInTheDocument();
  });

  it('shows a cancelled invoice as not counting', async () => {
    const cancelled = DOCUMENT({ documentId: 'd-9', number: 'R-2026-009', counts: false, cancelledBy: { documentId: 'c-1', number: 'S-2026-001', issueDate: '2026-03-04' } });
    mockApi(routes({ 'POST /api/commands/recapitulative_statement.get': () => ok(STATEMENT({ rows: [ROW({ documents: [cancelled] })] })) }));
    const user = userEvent.setup();
    renderApp('/vat/zm/month/2026/2');
    await user.click(await screen.findByRole('button', { name: /Rechnungen zu DE123456789/u }));
    expect(screen.getByText(/storniert durch S-2026-001 vom 04\.03\.2026, zählt nicht/u)).toBeInTheDocument();
  });

  it('lists problems in plain sentences with a link to the invoice and holds the CSV back for an error', async () => {
    const problems = [
      { code: 'missing_vat_id', severity: 'error', documentId: 'd-7', documentNumber: 'R-2026-007', vatId: null, customerName: 'Ohne UID GmbH' },
      { code: 'negative_sum', severity: 'warning', documentId: null, documentNumber: null, vatId: 'DE123456789', customerName: 'Beispiel GmbH' },
      { code: 'brand_new_code', severity: 'warning', documentId: null, documentNumber: null, vatId: null, customerName: null },
    ];
    const api = mockApi(routes({ 'POST /api/commands/recapitulative_statement.get': () => ok(STATEMENT({ problems })) }));
    renderApp('/vat/zm/month/2026/2');
    const block = await screen.findByTestId('zm-problems');
    const items = within(block).getAllByTestId('zm-problem');
    expect(items).toHaveLength(3);
    expect(items[0]).toHaveTextContent('Die Rechnung R-2026-007 an Ohne UID GmbH hat keine UID des Kunden');
    expect(items[0]).toHaveTextContent('Fehler');
    expect(within(items[0] as HTMLElement).getByRole('link', { name: 'Rechnung R-2026-007 öffnen' })).toHaveAttribute('href', '/invoices/d-7');
    expect(items[1]).toHaveTextContent('kleiner als null');
    expect(items[2]).toHaveTextContent('MARIE hat dazu noch keinen erklärenden Text');
    expect(block.textContent).not.toContain('brand_new_code');
    const csv = screen.getByTestId('zm-csv');
    expect(csv).toBeDisabled();
    expect(screen.getByText(/Die CSV-Datei gibt es erst, wenn die Fehler/u)).toBeInTheDocument();
    expect(api.callsTo('POST /api/commands/recapitulative_statement.export')).toHaveLength(0);
  });

  it('names the earlier statement to correct, old and new amount, and marks the rule as not reviewed', async () => {
    const correction = {
      period: { kind: 'month', year: 2026, number: 1, from: '2026-01-01', to: '2026-01-31' }, vatId: 'DE123456789', kind: 'service', previousAmount: 1000, newAmount: 400, amount: -600, exactAmount: -60_000, customerNames: ['Beispiel GmbH'],
      documents: [DOCUMENT({ counts: false, cancelledBy: { documentId: 'c-1', number: 'S-2026-001', issueDate: '2026-02-10' } })],
    };
    mockApi(routes({ 'POST /api/commands/recapitulative_statement.get': () => ok(STATEMENT({ corrections: [correction], notes: [{ code: 'figures_for_typing', documentIds: [] }, { code: 'corrections_needed', documentIds: ['d-1'] }] })) }));
    renderApp('/vat/zm/month/2026/2');
    const block = await screen.findByTestId('zm-corrections');
    expect(within(block).getByText(/In der Meldung Jänner 2026 \(UID DE123456789, Sonstige Leistung\): bisher 1000 EUR, richtig wäre 400 EUR\./u)).toBeInTheDocument();
    expect(within(block).getByText(/Art\. 21 Abs\. 8/u)).toBeInTheDocument();
    expect(within(block).getByText(/von keiner Steuerberatung geprüft/u)).toBeInTheDocument();
    expect(within(block).getByText(/Storniert: S-2026-001\./u)).toBeInTheDocument();
    expect(within(block).getByRole('link', { name: 'Meldung Jänner 2026 öffnen' })).toHaveAttribute('href', '/vat/zm/month/2026/1');
    expect(screen.getByTestId('zm-note-corrections_needed')).toBeInTheDocument();
  });

  it('says nothing to report for an empty period and offers no file', async () => {
    mockApi(routes({ 'POST /api/commands/recapitulative_statement.get': () => ok(STATEMENT({ rows: [], totals: { rows: 0, amount: 0, exactAmount: 0, byKind: [] }, notes: [{ code: 'figures_for_typing', documentIds: [] }, { code: 'nothing_to_file', documentIds: [] }] })) }));
    renderApp('/vat/zm/month/2026/2');
    expect(await screen.findByTestId('zm-empty')).toHaveTextContent('Nichts zu melden');
    expect(screen.queryByTestId('zm-rows')).not.toBeInTheDocument();
    expect(screen.getByTestId('zm-csv')).toBeDisabled();
  });

  it('falls back to a neutral sentence for a note code it has no words for', async () => {
    mockApi(routes({ 'POST /api/commands/recapitulative_statement.get': () => ok(STATEMENT({ notes: [{ code: 'something_new', documentIds: [] }] })) }));
    const { container } = renderApp('/vat/zm/month/2026/2');
    expect(await screen.findByText(/Ein weiterer Hinweis zu dieser Liste/u)).toBeInTheDocument();
    expect(container.textContent).not.toContain('something_new');
  });

  it('downloads the CSV in the language of the screen', async () => {
    const create = vi.fn((_blob: Blob) => 'blob:test');
    vi.stubGlobal('URL', Object.assign(URL, { createObjectURL: create, revokeObjectURL: vi.fn() }));
    const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => undefined);
    const api = mockApi(routes({ 'POST /api/commands/recapitulative_statement.export': () => ok({ fileName: 'zm-2026-m02.csv', mimeType: 'text/csv', sha256: 'x', size: 3, contentBase64: btoa('a;b') }) }));
    const user = userEvent.setup();
    renderApp('/vat/zm/month/2026/2');
    await user.click(await screen.findByTestId('zm-csv'));
    await vi.waitFor(() => expect(create).toHaveBeenCalled());
    expect(api.callsTo('POST /api/commands/recapitulative_statement.export')[0]?.body).toEqual({ year: 2026, kind: 'month', number: 2, locale: 'de' });
    click.mockRestore();
  });

  it('shows the refusal of the server when the file cannot be made', async () => {
    mockApi(routes({ 'POST /api/commands/recapitulative_statement.export': () => fail(422, 'domain_error', 'x', { code: 'recapitulative_statement_has_problems' }) }));
    const user = userEvent.setup();
    renderApp('/vat/zm/month/2026/2');
    await user.click(await screen.findByTestId('zm-csv'));
    expect(await screen.findByRole('alert')).toHaveTextContent('Die CSV-Datei gibt es erst');
  });
});
