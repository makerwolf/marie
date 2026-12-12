import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { fail, mockApi, ok, sessionView, signedInRoutes, type Handler } from '../../test/mockApi';
import { renderApp } from '../../test/render';
import { earlierYearOf, openShould, periodsText, waitingFor, type CloseCheck } from './closeModel';

afterEach(() => vi.unstubAllGlobals());

const BLOCKS = ['year_not_over', 'depreciation_missing', 'earlier_year_open', 'draft_entries'] as const;
const SHOULD = ['receipts_unbooked', 'bank_transactions_open', 'vat_periods_unfiled', 'inquiries_open', 'suspense_balance', 'accounts_without_line'] as const;

/** A checklist of 2026: everything fine except what `open` names (key to count, with an optional detail). */
const check = (open: Record<string, number | [number, string]> = {}, extra: Partial<CloseCheck> = {}): CloseCheck => {
  const items = [...BLOCKS, ...SHOULD].map((key) => {
    const value = open[key];
    const count = value === undefined ? 0 : typeof value === 'number' ? value : value[0];
    const detail = Array.isArray(value) ? value[1] : undefined;
    return { key, weight: (BLOCKS as readonly string[]).includes(key) ? 'blocks' : 'should', count, open: count > 0, ...(detail !== undefined && { detail }) };
  });
  return { year: 2026, status: 'open', imported: false, canClose: !items.some((item) => item.weight === 'blocks' && item.open), items, ...extra } as CloseCheck;
};

const routes = (current: () => CloseCheck, overrides: Record<string, Handler> = {}) =>
  signedInRoutes({
    'POST /api/commands/fiscal_year.close_check': () => ok(current()),
    'POST /api/commands/fiscal_year.list': () => ok({ years: [] }),
    ...overrides,
  });

describe('the model', () => {
  it('knows what the button waits for', () => {
    const blocked = check({ depreciation_missing: 2 });
    expect(waitingFor(blocked, new Set())).toBe('blocks');
    const open = check({ receipts_unbooked: 3, inquiries_open: 1 });
    expect(openShould(open).map((item) => item.key)).toEqual(['receipts_unbooked', 'inquiries_open']);
    expect(waitingFor(open, new Set(['receipts_unbooked']))).toBe('accept');
    expect(waitingFor(open, new Set(['receipts_unbooked', 'inquiries_open']))).toBeNull();
    expect(waitingFor(check(), new Set())).toBeNull();
  });

  it('reads the earliest open year and words the VAT periods', () => {
    expect(earlierYearOf(check({ earlier_year_open: [1, '2024'] }))).toBe(2024);
    expect(earlierYearOf(check())).toBeNull();
    expect(periodsText('2026-11, 2026-12, 2026-Q4')).toBe('11/2026, 12/2026, Q4/2026');
  });
});

describe('the checklist', () => {
  it('lists every point with a state in words, a sentence with the count and a link to where it is solved', async () => {
    mockApi(
      routes(() =>
        check({ depreciation_missing: 2, draft_entries: 1, receipts_unbooked: 3, bank_transactions_open: 1, vat_periods_unfiled: [2, '2026-11, 2026-12'], inquiries_open: 2, suspense_balance: 1, accounts_without_line: 1, earlier_year_open: [1, '2025'] }),
      ),
    );
    renderApp('/year-end/close?year=2026');
    expect(await screen.findByRole('heading', { level: 1, name: 'Jahr 2026 abschließen' })).toBeInTheDocument();
    const blocks = await screen.findByTestId('close-blocks');
    expect(within(blocks).getByRole('heading', { level: 2, name: 'Was vorher erledigt sein muss' })).toBeInTheDocument();
    expect(within(screen.getByTestId('close-should')).getByRole('heading', { level: 2, name: 'Was vorher erledigt sein sollte' })).toBeInTheDocument();
    const item = (key: string): HTMLElement => screen.getAllByTestId('close-item').find((candidate) => candidate.getAttribute('data-key') === key) as HTMLElement;
    expect(screen.getAllByTestId('close-item')).toHaveLength(10);

    expect(within(item('year_not_over')).getByTestId('close-state')).toHaveTextContent('erledigt');
    expect(item('year_not_over')).toHaveTextContent('Das Jahr 2026 ist vorbei.');
    expect(within(item('depreciation_missing')).getByTestId('close-state')).toHaveTextContent('offen');
    expect(item('depreciation_missing')).toHaveTextContent('für 2 Anlagen noch nicht gebucht');
    expect(within(item('depreciation_missing')).getByRole('link', { name: 'Anlagenverzeichnis 2026 öffnen' })).toHaveAttribute('href', '/assets?year=2026');
    expect(within(item('earlier_year_open')).getByRole('link', { name: 'Jahr 2025 abschließen' })).toHaveAttribute('href', '/year-end/close?year=2025');
    expect(within(item('draft_entries')).getByRole('link', { name: 'Entwürfe ansehen' })).toHaveAttribute('href', '/journal?status=draft');
    expect(item('draft_entries')).toHaveTextContent('1 Buchung im Entwurf');
    expect(within(item('receipts_unbooked')).getByRole('link', { name: 'Belege ansehen' })).toHaveAttribute('href', '/receipts?status=needs_review');
    expect(item('receipts_unbooked')).toHaveTextContent('3 Belege');
    expect(within(item('bank_transactions_open')).getByRole('link', { name: 'Bank öffnen' })).toHaveAttribute('href', '/bank');
    expect(within(item('vat_periods_unfiled')).getByRole('link', { name: 'Umsatzsteuer 2026 öffnen' })).toHaveAttribute('href', '/vat?year=2026');
    expect(item('vat_periods_unfiled')).toHaveTextContent('2 Zeiträume der Umsatzsteuer ist noch keine Meldung abgegeben: 11/2026, 12/2026');
    expect(within(item('inquiries_open')).getByRole('link', { name: 'Offene Rückfragen ansehen' })).toHaveAttribute('href', '/inquiries?filter=open');
    expect(within(item('suspense_balance')).getByRole('link', { name: 'Journal öffnen' })).toHaveAttribute('href', '/journal');
    expect(within(item('accounts_without_line')).getByRole('link', { name: 'Konten ohne Kennzahl ansehen' })).toHaveAttribute('href', '/year-end?year=2026');
    // The report before closing, and what closing locks.
    expect(screen.getByRole('link', { name: 'Sehen Sie sich vorher den Bericht E 1a 2026 an.' })).toHaveAttribute('href', '/year-end?year=2026');
    expect(screen.getByTestId('close-locks')).toHaveTextContent('niemand mehr etwas mit einem Datum in 2026 buchen');
    expect(screen.getByRole('heading', { level: 2, name: 'Es gibt kein Zurück' })).toBeInTheDocument();
    expect(screen.getByText(/offene Frage/u)).toBeInTheDocument();
  });

  it('says from when a year not over can be closed and gives that point no link', async () => {
    mockApi(routes(() => check({ year_not_over: 1 })));
    renderApp('/year-end/close?year=2026');
    const row = (await screen.findAllByTestId('close-item')).find((candidate) => candidate.getAttribute('data-key') === 'year_not_over') as HTMLElement;
    expect(row).toHaveTextContent('noch nicht vorbei');
    expect(row).toHaveTextContent('1. Jänner 2027');
    expect(within(row).queryByRole('link')).not.toBeInTheDocument();
  });

  it('keeps the button off while a blocker is open, with the reason next to it, and offers no tick for a blocker', async () => {
    mockApi(routes(() => check({ depreciation_missing: 1, receipts_unbooked: 1 })));
    renderApp('/year-end/close?year=2026');
    const button = await screen.findByRole('button', { name: 'Jahr 2026 endgültig abschließen' });
    expect(button).toBeDisabled();
    expect(screen.getByTestId('close-year-reason')).toHaveTextContent('Erst wenn alles unter „Was vorher erledigt sein muss“ erledigt ist.');
    expect(button).toHaveAccessibleDescription(/Erst wenn alles/u);
    expect(screen.getAllByRole('checkbox')).toHaveLength(1);
  });

  it('waits for a tick on every open "should" point, then enables the button', async () => {
    const user = userEvent.setup();
    mockApi(routes(() => check({ receipts_unbooked: 1, inquiries_open: 1 })));
    renderApp('/year-end/close?year=2026');
    const button = await screen.findByRole('button', { name: 'Jahr 2026 endgültig abschließen' });
    expect(button).toBeDisabled();
    expect(screen.getByTestId('close-year-reason')).toHaveTextContent('„Trotzdem abschließen“');
    await user.click(screen.getByRole('checkbox', { name: 'Trotzdem abschließen: Belege sind noch nicht gebucht' }));
    expect(button).toBeDisabled();
    await user.click(screen.getByRole('checkbox', { name: 'Trotzdem abschließen: Rückfragen sind noch offen' }));
    expect(button).toBeEnabled();
    expect(screen.queryByTestId('close-year-reason')).not.toBeInTheDocument();
  });

  it('shows the checklist and a sentence, but no button and no ticks, without the right to book', async () => {
    mockApi(routes(() => check({ receipts_unbooked: 1 }), { 'GET /api/auth/session': () => ok(sessionView({ scopes: ['ledger:read'] })) }));
    renderApp('/year-end/close?year=2026');
    expect(await screen.findByText('Zum Abschließen brauchen Sie das Recht zu buchen. Fragen Sie die Inhaberin oder den Inhaber.')).toBeInTheDocument();
    expect(screen.getAllByTestId('close-item')).toHaveLength(10);
    expect(screen.queryByRole('button', { name: /endgültig abschließen/u })).not.toBeInTheDocument();
    expect(screen.queryByRole('checkbox')).not.toBeInTheDocument();
  });

  it('opens on the earliest open year when the address names none', async () => {
    const now = new Date().getFullYear();
    const seen: number[] = [];
    mockApi(
      routes(() => check(), {
        'POST /api/commands/fiscal_year.close_check': (call) => {
          seen.push(call.body.year);
          return ok(call.body.year === now - 1 ? { ...check({ earlier_year_open: [1, String(now - 3)] }), year: now - 1 } : { ...check(), year: call.body.year });
        },
      }),
    );
    renderApp('/year-end/close');
    expect(await screen.findByRole('heading', { level: 1, name: `Jahr ${now - 3} abschließen` })).toBeInTheDocument();
    expect(seen).toEqual(expect.arrayContaining([now - 1, now - 3]));
  });
});

describe('the close', () => {
  it('asks for the year in a dialog, repeats the accepted points and sends their keys; then the year shows as closed', async () => {
    const user = userEvent.setup();
    let state: CloseCheck = check({ receipts_unbooked: 2, suspense_balance: 1 });
    const api = mockApi(
      routes(() => state, {
        'POST /api/commands/fiscal_year.close': () => {
          state = check({}, { status: 'closed', canClose: false });
          return ok({ year: 2026, status: 'closed', imported: false, closedAt: '2026-12-15T10:00:00.000Z', closedBy: { type: 'user', id: 'u-1' }, accepted: [] });
        },
        'POST /api/commands/fiscal_year.list': () => ok({ years: state.status === 'closed' ? [{ year: 2026, status: 'closed', imported: false, closedAt: '2026-12-15T10:00:00.000Z', closedBy: { type: 'user', id: 'u-1' } }] : [] }),
      }),
    );
    renderApp('/year-end/close?year=2026');
    await user.click(await screen.findByRole('checkbox', { name: 'Trotzdem abschließen: Belege sind noch nicht gebucht' }));
    await user.click(screen.getByRole('checkbox', { name: 'Trotzdem abschließen: Auf „Zu klärende Buchungen“ steht noch ein Betrag' }));
    await user.click(screen.getByRole('button', { name: 'Jahr 2026 endgültig abschließen' }));

    const dialog = await screen.findByRole('dialog');
    expect(within(dialog).getByTestId('close-dialog-accepted')).toHaveTextContent('2 Belege');
    expect(within(dialog).getByTestId('close-dialog-accepted')).toHaveTextContent('Zu klärende Buchungen');
    const field = within(dialog).getByLabelText('Tippen Sie zur Bestätigung das Jahr ein: 2026');
    expect(field).toHaveFocus();
    const confirm = within(dialog).getByRole('button', { name: 'Jahr 2026 abschließen' });
    expect(confirm).toBeDisabled();
    await user.keyboard('2025');
    expect(confirm).toBeDisabled();
    expect(within(dialog).getByText('Das ist nicht das Jahr 2026.')).toBeInTheDocument();
    await user.keyboard('{Enter}');
    expect(api.callsTo('POST /api/commands/fiscal_year.close')).toHaveLength(0);
    await user.clear(field);
    await user.keyboard('2026');
    expect(confirm).toBeEnabled();
    await user.keyboard('{Enter}');

    await waitFor(() => expect(api.callsTo('POST /api/commands/fiscal_year.close')).toHaveLength(1));
    expect(api.callsTo('POST /api/commands/fiscal_year.close')[0]?.body).toEqual({ year: 2026, accepted: ['receipts_unbooked', 'suspense_balance'] });
    expect(await screen.findByTestId('year-closed')).toHaveTextContent('Das Jahr 2026 wurde abgeschlossen.');
    expect(screen.getByRole('heading', { level: 2, name: 'Das Jahr 2026 ist abgeschlossen' })).toBeInTheDocument();
    expect(screen.getByText('Abgeschlossen am 15. Dezember 2026.')).toBeInTheDocument();
    expect(screen.queryByTestId('close-item')).not.toBeInTheDocument();
  });

  it('sends no accepted key when nothing is open', async () => {
    const user = userEvent.setup();
    const api = mockApi(routes(() => check(), { 'POST /api/commands/fiscal_year.close': () => ok({ year: 2026, status: 'closed', imported: false, closedAt: null, closedBy: null, accepted: [] }) }));
    renderApp('/year-end/close?year=2026');
    await user.click(await screen.findByRole('button', { name: 'Jahr 2026 endgültig abschließen' }));
    const dialog = await screen.findByRole('dialog');
    expect(dialog).toHaveTextContent('Es ist nichts mehr offen.');
    await user.keyboard('2026{Enter}');
    await waitFor(() => expect(api.callsTo('POST /api/commands/fiscal_year.close')).toHaveLength(1));
    expect(api.callsTo('POST /api/commands/fiscal_year.close')[0]?.body).toEqual({ year: 2026, accepted: [] });
  });

  it('shows a refusal of the server in the dialog in words and reads the checklist again', async () => {
    const user = userEvent.setup();
    let state = check({ receipts_unbooked: 1 });
    const api = mockApi(
      routes(() => state, {
        'POST /api/commands/fiscal_year.close': () => {
          state = check({ receipts_unbooked: 1, bank_transactions_open: 4 });
          return fail(422, 'domain_error', 'Fiscal year 2026 has open items that must be accepted by name (accepted): bank_transactions_open (4).', { code: 'close_check_open' });
        },
      }),
    );
    renderApp('/year-end/close?year=2026');
    await user.click(await screen.findByRole('checkbox', { name: 'Trotzdem abschließen: Belege sind noch nicht gebucht' }));
    await user.click(screen.getByRole('button', { name: 'Jahr 2026 endgültig abschließen' }));
    const dialog = await screen.findByRole('dialog');
    await user.keyboard('2026{Enter}');
    expect(await within(dialog).findByText(/ein Punkt offen geworden, den Sie nicht bestätigt haben/u)).toBeInTheDocument();
    await waitFor(() => expect(api.callsTo('POST /api/commands/fiscal_year.close_check').length).toBeGreaterThan(1));
    expect(screen.getAllByTestId('close-item').find((candidate) => candidate.getAttribute('data-key') === 'bank_transactions_open')).toHaveAttribute('data-open', 'true');
  });

  it('words the other two refusals', async () => {
    const user = userEvent.setup();
    for (const [code, text] of [
      ['close_blocked', /etwas offen, das vorher erledigt sein muss/u],
      ['depreciation_missing', /Buchen Sie zuerst die Abschreibung/u],
    ] as const) {
      mockApi(routes(() => check(), { 'POST /api/commands/fiscal_year.close': () => fail(422, 'domain_error', 'Refused.', { code }) }));
      const view = renderApp('/year-end/close?year=2026');
      await user.click(await screen.findByRole('button', { name: 'Jahr 2026 endgültig abschließen' }));
      const dialog = await screen.findByRole('dialog');
      await user.keyboard('2026{Enter}');
      expect(await within(dialog).findByText(text)).toBeInTheDocument();
      view.unmount();
      vi.unstubAllGlobals();
    }
  });
});

describe('a closed year', () => {
  it('says so with the date and no checklist, and links to the report', async () => {
    mockApi(
      routes(() => check({}, { status: 'closed', canClose: false }), {
        'POST /api/commands/fiscal_year.list': () => ok({ years: [{ year: 2026, status: 'closed', imported: false, closedAt: '2027-01-20T09:00:00.000Z', closedBy: { type: 'user', id: 'u-1' } }] }),
      }),
    );
    renderApp('/year-end/close?year=2026');
    expect(await screen.findByRole('heading', { level: 1, name: 'Das Jahr 2026 ist abgeschlossen' })).toBeInTheDocument();
    expect(await screen.findByText('Abgeschlossen am 20. Jänner 2027.')).toBeInTheDocument();
    expect(screen.queryByTestId('close-item')).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /endgültig abschließen/u })).not.toBeInTheDocument();
    expect(screen.getByTestId('close-locks')).toHaveTextContent('Belege und Buchungen des Jahres bleiben les- und herunterladbar');
    expect(screen.getByRole('link', { name: 'Den Bericht E 1a 2026 ansehen' })).toHaveAttribute('href', '/year-end?year=2026');
  });

  it('says that an imported year came from the old system', async () => {
    mockApi(routes(() => check({}, { status: 'closed', canClose: false, imported: true })));
    renderApp('/year-end/close?year=2026');
    expect(await screen.findByText('Das Jahr wurde aus dem alten System als abgeschlossen übernommen.')).toBeInTheDocument();
  });

  it('is marked on the report page next to the year', async () => {
    mockApi(
      signedInRoutes({
        'POST /api/commands/annual_report.get': () => ok({ year: 2026, currency: 'EUR', form: null, profitVatTreatment: 'net', lines: [], unassigned: [], vat: [], totals: { income: { amount: 0, previousAmount: 0 }, expenses: { amount: 0, previousAmount: 0 }, result: { amount: 0, previousAmount: 0 }, corrections: { amount: 0, previousAmount: 0 }, resultAfterCorrections: { amount: 0, previousAmount: 0 } }, plannedDepreciation: { amount: 0, assets: 0 }, allowanceProposal: null, notes: [] }),
        'POST /api/commands/account.list': () => ok({ accounts: [] }),
        'POST /api/commands/fiscal_year.list': () => ok({ years: [{ year: 2026, status: 'closed', imported: false, closedAt: '2027-01-20T09:00:00.000Z', closedBy: null }] }),
      }),
    );
    renderApp('/year-end?year=2026');
    expect(await screen.findByTestId('year-closed-mark')).toHaveTextContent('abgeschlossen');
    expect(screen.getByRole('link', { name: 'Jahr abschließen' })).toHaveAttribute('href', '/year-end/close?year=2026');
  });
});
