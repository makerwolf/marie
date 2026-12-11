import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { fail, mockApi, ok, sessionView, signedInRoutes, type Handler } from '../../test/mockApi';
import { renderApp } from '../../test/render';

afterEach(() => vi.unstubAllGlobals());

const SCOPES = ['ledger:read', 'handover:export', 'members:read'];
const LAST_YEAR = new Date().getFullYear() - 1;

const PREVIEW = {
  from: `${LAST_YEAR}-01-01`,
  to: `${LAST_YEAR}-12-31`,
  counts: { entries: 12, entryLines: 30, accounts: 40, receipts: 1, invoices: 3, openItems: 2, vatReturns: 4, assets: 0, privateRows: 0, inquiryPosts: 5, statements: 1 },
  documents: { count: 6, bytes: 2_500_000 },
  files: 20,
  notes: [
    { code: 'receipts_needs_review', count: 2 },
    { code: 'draft_entries', count: 1 },
    { code: 'asset_register_unavailable', count: 1 },
  ],
  fileList: [
    { path: 'LIESMICH.txt', description: 'Wie das Paket zu lesen ist.' },
    { path: 'journal.csv', description: 'Eine Zeile je Buchungszeile.' },
  ],
};

function routes(overrides: Record<string, Handler> = {}, scopes = SCOPES) {
  return signedInRoutes({
    'GET /api/auth/session': () => ok(sessionView({ scopes })),
    'POST /api/commands/handover.preview': () => ok(PREVIEW),
    ...overrides,
  });
}

describe('the page Übergabepaket', () => {
  it('offers the last complete year, shows the preview in words with the notes, and links the download for exactly that period', async () => {
    const calls: unknown[] = [];
    mockApi(routes({ 'POST /api/commands/handover.preview': (request) => { calls.push(request.body); return ok(PREVIEW); } }));
    const user = userEvent.setup();
    renderApp('/handover');
    await screen.findByRole('heading', { name: 'Übergabepaket', level: 1 });
    expect(screen.getByLabelText('Zeitraum wählen')).toHaveValue(String(LAST_YEAR));
    // No download before the preview.
    expect(screen.queryByTestId('handover-download')).not.toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Vorschau anzeigen' }));
    const preview = await screen.findByTestId('handover-preview');
    expect(within(preview).getByText('12 Buchungen')).toBeInTheDocument();
    expect(within(preview).getByText('6 Dokumente mit zusammen 2,5 MB')).toBeInTheDocument();
    const notes = screen.getByTestId('handover-notes');
    expect(within(notes).getByText(/2 Belege des Zeitraums warten noch auf Ihre Prüfung/u)).toBeInTheDocument();
    expect(within(notes).getByRole('link', { name: 'Belege ansehen' })).toHaveAttribute('href', '/receipts?status=needs_review');
    expect(within(notes).getByRole('link', { name: 'Entwürfe ansehen' })).toHaveAttribute('href', '/journal?status=draft');
    expect(within(notes).getByText(/kein Anlageverzeichnis erstellen/u)).toBeInTheDocument();
    expect(within(notes).getByText(/halten den Download nicht auf/u)).toBeInTheDocument();
    expect(calls).toEqual([{ from: `${LAST_YEAR}-01-01`, to: `${LAST_YEAR}-12-31` }]);
    expect(screen.getByTestId('handover-download')).toHaveAttribute('href', `/api/handover-package?from=${LAST_YEAR}-01-01&to=${LAST_YEAR}-12-31`);
    expect(within(screen.getByTestId('handover-contents')).getByText('journal.csv')).toBeInTheDocument();
  });

  it('takes an own period, and asks for a new preview when the period changes', async () => {
    mockApi(routes());
    const user = userEvent.setup();
    renderApp('/handover');
    await screen.findByRole('heading', { name: 'Übergabepaket', level: 1 });
    await user.click(screen.getByRole('button', { name: 'Vorschau anzeigen' }));
    await screen.findByTestId('handover-download');
    await user.selectOptions(screen.getByLabelText('Zeitraum wählen'), 'other');
    expect(screen.getByRole('button', { name: 'Vorschau anzeigen' })).toBeDisabled();
    await user.type(screen.getByLabelText('Von (erster Tag)'), '1.3.2026');
    await user.type(screen.getByLabelText('Bis (letzter Tag)'), '28.2.2026');
    expect(screen.getByText('Das Ende liegt vor dem Anfang.')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Vorschau anzeigen' })).toBeDisabled();
    await user.clear(screen.getByLabelText('Bis (letzter Tag)'));
    await user.type(screen.getByLabelText('Bis (letzter Tag)'), '31.3.2026');
    expect(screen.queryByTestId('handover-download')).not.toBeInTheDocument();
    expect(screen.getByText(/Zeigen Sie zuerst die Vorschau/u)).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Vorschau anzeigen' }));
    await waitFor(() => expect(screen.getByTestId('handover-download')).toHaveAttribute('href', '/api/handover-package?from=2026-03-01&to=2026-03-31'));
  });

  it('says in words that a period is too long', async () => {
    mockApi(routes({ 'POST /api/commands/handover.preview': () => fail(422, 'domain_error', 'A package covers at most 10 calendar years.', { code: 'range_too_long' }) }));
    const user = userEvent.setup();
    renderApp('/handover');
    await screen.findByRole('heading', { name: 'Übergabepaket', level: 1 });
    await user.click(screen.getByRole('button', { name: 'Vorschau anzeigen' }));
    expect(await screen.findByText(/höchstens zehn Kalenderjahre/u)).toBeInTheDocument();
    expect(screen.queryByTestId('handover-download')).not.toBeInTheDocument();
  });
});

describe('the ways in', () => {
  it('shows a card on the settings page to a person who may export', async () => {
    mockApi(routes());
    renderApp('/settings');
    expect(await screen.findByTestId('handover-link')).toHaveAttribute('href', '/handover');
  });

  it('shows no card to a role without the scope', async () => {
    mockApi(routes({}, ['ledger:read', 'members:read']));
    renderApp('/settings');
    await screen.findByTestId('members-link');
    expect(screen.queryByTestId('handover-link')).not.toBeInTheDocument();
  });
});
