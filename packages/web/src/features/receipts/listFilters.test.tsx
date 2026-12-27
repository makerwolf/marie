import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { PERIOD, mockApi, ok, sessionView, signedInRoutes, type Handler } from '../../test/mockApi';
import { renderApp } from '../../test/render';

afterEach(() => {
  vi.unstubAllGlobals();
  globalThis.sessionStorage.clear();
  globalThis.localStorage.clear();
});

const receipt = (id: string, overrides: Record<string, unknown> = {}) => ({
  id, origin: 'capture', kind: 'invoice', direction: 'expense', status: 'booked', supplierName: `Lieferant ${id}`, supplierVatId: null, documentNumber: `R-${id}`, issueDate: '2026-03-10',
  serviceDateFrom: null, serviceDateTo: '2026-03-08', dueDate: null, currency: 'EUR', netTotal: 4000, taxTotal: 800, grossTotal: 4800, paymentHints: {}, rejectedReason: null, reviewedAt: null, reviewedBy: null,
  createdAt: '2026-03-10T10:00:00Z', createdBy: { type: 'user', id: 'u-1' }, journalEntryId: null, fx: null, fileName: null, fileMimeType: 'application/pdf', series: null, ...overrides,
});

const routes = (list: (body: any) => unknown, overrides: Record<string, Handler> = {}) =>
  signedInRoutes({
    'GET /api/auth/session': () => ok(sessionView({ scopes: ['receipts:read', 'receipts:write', 'ledger:read'] })),
    'POST /api/commands/receipt.list': (call) => ok(list(call.body)),
    ...overrides,
  });

const page = (receipts: unknown[], extra: Record<string, unknown> = {}) => ({ receipts, nextAfterId: null, withoutDate: 0, withoutAmount: 0, ...extra });

describe('the receipt list filters (ADR-0053)', () => {
  it('sends what the address holds: period, second date, amount, direction and the order by date', async () => {
    const api = mockApi(routes(() => page([receipt('1')])));
    renderApp('/receipts?status=booked&period=2026-03&date=payment&min=1000&max=5000&dir=income');
    await screen.findByText('Lieferant 1');
    const body = api.callsTo('POST /api/commands/receipt.list').at(-1)?.body;
    expect(body).toMatchObject({ status: 'booked', order: 'newest', from: '2026-03-01', to: '2026-03-31', dateField: 'payment', amountFrom: 1000, amountTo: 5000, direction: 'income' });
    expect(body.missing).toBeUndefined();
  });

  it('still reads the old address key `direction`', async () => {
    const api = mockApi(routes(() => page([receipt('1')])));
    renderApp('/receipts?direction=income');
    await screen.findByText('Lieferant 1');
    expect(api.callsTo('POST /api/commands/receipt.list').at(-1)?.body).toMatchObject({ direction: 'income' });
  });

  it('removes a chip from the address and keeps the tab and the other filters', async () => {
    const user = userEvent.setup();
    const { history } = (mockApi(routes(() => page([receipt('1')]))), renderApp('/receipts?status=booked&period=2026-03&min=1000'));
    const chips = await screen.findByTestId('list-filter-chips');
    await user.click(within(chips).getByRole('button', { name: /Betrag|ab 10,00|10,00/u }));
    await waitFor(() => expect(history.location.search).not.toContain('min='));
    expect(history.location.search).toContain('status=booked');
    expect(history.location.search).toContain('period=2026-03');
  });

  it('says what dropped out, and "anzeigen" puts `missing` in the address; its chip takes it back', async () => {
    const user = userEvent.setup();
    const api = mockApi(routes((body) => (body.missing === 'date' ? page([receipt('9', { issueDate: null })]) : page([receipt('1')], { withoutDate: 3, withoutAmount: 2 }))));
    const { history } = renderApp('/receipts?status=booked&period=this-year');
    expect(await screen.findByText(/3 Belege ohne Belegdatum/u)).toBeInTheDocument();
    expect(screen.getByText(/2 Belege ohne Betrag/u)).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: /3 Belege ohne Belegdatum anzeigen/u }));
    await waitFor(() => expect(history.location.search).toContain('missing=date'));
    await screen.findByText('Lieferant 9');
    expect(api.callsTo('POST /api/commands/receipt.list').at(-1)?.body).toMatchObject({ missing: 'date' });
    expect(screen.queryByTestId('dropped-notice')).not.toBeInTheDocument();
    await user.click(within(screen.getByTestId('list-filter-chips')).getByRole('button', { name: /Ohne Datum/u }));
    await waitFor(() => expect(history.location.search).not.toContain('missing='));
  });

  it('names unpaid receipts under the payment date', async () => {
    mockApi(routes(() => page([receipt('1')], { withoutDate: 4 })));
    renderApp('/receipts?status=booked&period=2026-03&date=payment');
    expect(await screen.findByText(/4 Belege noch nicht bezahlt erfasst/u)).toBeInTheDocument();
  });

  it('shows the filtered empty state instead of the normal one, and clears the filters', async () => {
    const user = userEvent.setup();
    mockApi(routes(() => page([])));
    const { history } = renderApp('/receipts?status=booked&period=2026-03&min=100');
    const empty = await screen.findByTestId('filtered-empty');
    expect(screen.queryByTestId('receipts-empty')).not.toBeInTheDocument();
    await user.click(within(empty).getByRole('button'));
    await waitFor(() => expect(history.location.search).not.toContain('period='));
    expect(history.location.search).toContain('status=booked');
    expect(await screen.findByTestId('receipts-empty')).toBeInTheDocument();
  });

  it('keeps the filters in the links of the tabs, and a note when an amount meets a foreign currency', async () => {
    mockApi(routes(() => page([receipt('1', { currency: 'USD' })])));
    renderApp('/receipts?status=booked&period=2026-03&min=100');
    expect(await screen.findByTestId('filter-currency-note')).toBeInTheDocument();
    const href = screen.getByRole('tab', { name: 'Bereit' }).getAttribute('href') ?? '';
    expect(href).toContain('status=ready');
    expect(href).toContain('period=2026-03');
    expect(href).toContain('min=100');
  });

  it('shows the supply date in the row under that choice', async () => {
    mockApi(routes(() => page([receipt('1')]), { 'POST /api/commands/tax_profile.list': () => ok({ periods: [{ ...PERIOD, vatBasis: 'accrual' }] }) }));
    renderApp('/receipts?status=booked&period=2026-03&date=supply');
    const row = (await screen.findByText('Lieferant 1')).closest('a') as HTMLElement;
    await waitFor(() => expect(row).toHaveTextContent('08.03.2026'));
  });
});

describe('the sort buttons of the receipt list', () => {
  const sortOf = (api: ReturnType<typeof mockApi>) => {
    const body = api.callsTo('POST /api/commands/receipt.list').at(-1)?.body;
    return { sort: body.sort, order: body.order };
  };

  it('sorts by date, newest first, and keeps that out of the address', async () => {
    const api = mockApi(routes(() => page([receipt('1')])));
    const { history } = renderApp('/receipts?status=booked');
    await screen.findByText('Lieferant 1');
    expect(sortOf(api)).toEqual({ sort: 'date', order: 'newest' });
    const group = screen.getByRole('group', { name: 'Sortieren nach' });
    expect(within(group).getByRole('button', { name: /Belegdatum/u })).toHaveAttribute('aria-pressed', 'true');
    expect(within(group).getByRole('button', { name: /Belegdatum: absteigend/u })).toBeInTheDocument();
    expect(within(group).getByRole('button', { name: 'Name' })).toHaveAttribute('aria-pressed', 'false');
    expect(history.location.search).not.toContain('sort');
    expect(history.location.search).not.toContain('order');
  });

  it('a click on another column sorts by it with its first direction, a second click turns it; the address carries it through tabs and filters', async () => {
    const user = userEvent.setup();
    const api = mockApi(routes(() => page([receipt('1')])));
    const { history } = renderApp('/receipts?status=booked');
    await screen.findByText('Lieferant 1');
    const group = screen.getByRole('group', { name: 'Sortieren nach' });
    await user.click(within(group).getByRole('button', { name: 'Name' }));
    await waitFor(() => expect(sortOf(api)).toEqual({ sort: 'name', order: 'oldest' }));
    expect(history.location.search).toContain('sort=name');
    expect(history.location.search).not.toContain('order');
    await user.click(within(screen.getByRole('group', { name: 'Sortieren nach' })).getByRole('button', { name: /Name: aufsteigend/u }));
    await waitFor(() => expect(sortOf(api)).toEqual({ sort: 'name', order: 'newest' }));
    expect(history.location.search).toContain('order=desc');
    await user.click(within(screen.getByRole('group', { name: 'Sortieren nach' })).getByRole('button', { name: 'Betrag' }));
    await waitFor(() => expect(sortOf(api)).toEqual({ sort: 'amount', order: 'newest' }));
    expect(history.location.search).toContain('sort=amount');
    expect(history.location.search).not.toContain('order');
    // a tab and a filter keep the sort
    await user.click(screen.getByRole('tab', { name: 'Bereit' }));
    await waitFor(() => expect(history.location.search).toContain('status=ready'));
    expect(history.location.search).toContain('sort=amount');
    // back to the default: the address is clean again
    await user.click(within(screen.getByRole('group', { name: 'Sortieren nach' })).getByRole('button', { name: /Beleg(datum)?$/u }));
    await waitFor(() => expect(sortOf(api)).toEqual({ sort: 'date', order: 'newest' }));
    expect(history.location.search).not.toContain('sort=');
  });

  it('reads the sort from the address and sends the page cursor with it', async () => {
    const api = mockApi(routes(() => page([receipt('1')])));
    renderApp('/receipts?status=booked&sort=number&order=desc');
    await screen.findByText('Lieferant 1');
    expect(sortOf(api)).toEqual({ sort: 'number', order: 'newest' });
  });

  it('names the date of the filter on its button, and warns about currencies under the amount sort', async () => {
    mockApi(routes(() => page([receipt('1'), receipt('2', { currency: 'USD' })])));
    renderApp('/receipts?status=booked&period=2026-03&date=payment&sort=amount');
    await screen.findByText('Lieferant 1');
    expect(screen.getByRole('button', { name: 'Zahlungsdatum' })).toBeInTheDocument();
    expect(screen.getByText(/ohne Umrechnung verglichen/u)).toBeInTheDocument();
  });
});


describe('the reason of a rejected receipt in the list', () => {
  const rejected = (id: string, rejectedReason: string) => receipt(id, { status: 'rejected', issueDate: null, rejectedReason });

  it('stands in its own column under Abgelehnt, in words for the reasons the server writes itself', async () => {
    mockApi(routes(() => page([rejected('1', 'Gehört nicht zum Unternehmen'), rejected('2', 'replaced by an uploaded document'), rejected('3', 'Merged into receipt 0190-abc')])));
    renderApp('/receipts?status=rejected');
    await screen.findByText('Lieferant 1');
    expect(screen.getAllByTestId('rejected-reason').map((cell) => cell.textContent)).toEqual([
      'Begründung: Gehört nicht zum Unternehmen',
      'Begründung: Ersetzt durch ein hochgeladenes Dokument',
      'Begründung: Dateien liegen bei einem anderen Beleg',
    ]);
    expect(within(screen.getByTestId('receipts-sort')).getByText('Begründung')).toBeInTheDocument();
    // What is missing is no work to do on a rejected receipt.
    expect(screen.queryByText('Datum fehlt')).not.toBeInTheDocument();
  });

  it('stands in the rejected rows under Alle; the other rows say what is missing, and there is no heading', async () => {
    mockApi(routes(() => page([rejected('1', 'Doppelt fotografiert'), receipt('2', { status: 'needs_review', issueDate: null })])));
    renderApp('/receipts?status=all');
    const row = (await screen.findByText('Lieferant 1')).closest('a') as HTMLElement;
    expect(row).toHaveTextContent('Doppelt fotografiert');
    expect(screen.getAllByTestId('rejected-reason')).toHaveLength(1);
    expect(screen.getByText('Datum fehlt')).toBeInTheDocument();
    expect(within(screen.getByTestId('receipts-sort')).queryByText('Begründung')).not.toBeInTheDocument();
  });
});

describe('the receipt list loads its next receipts by itself', () => {
  it('fetches the next page when the end of the list comes into view, and once more when it is still in view', async () => {
    const observers: { callback: IntersectionObserverCallback; live: boolean }[] = [];
    vi.stubGlobal('IntersectionObserver', class {
      private readonly entry: { callback: IntersectionObserverCallback; live: boolean };
      constructor(callback: IntersectionObserverCallback) {
        this.entry = { callback, live: true };
        observers.push(this.entry);
      }
      observe(): void {}
      unobserve(): void {}
      disconnect(): void {
        this.entry.live = false;
      }
    });
    const show = (): void => {
      const entry = observers.filter((each) => each.live).at(-1);
      entry?.callback([{ isIntersecting: true } as IntersectionObserverEntry], {} as IntersectionObserver);
    };
    const api = mockApi(routes((body) => (body.afterId === undefined ? page([receipt('1')], { nextAfterId: '1' }) : body.afterId === '1' ? page([receipt('2')], { nextAfterId: '2' }) : page([receipt('3')]))));
    renderApp('/receipts?status=booked');
    await screen.findByText('Lieferant 1');
    expect(screen.queryByText('Lieferant 2')).not.toBeInTheDocument();
    await waitFor(() => expect(observers.some((each) => each.live)).toBe(true));
    show();
    await screen.findByText('Lieferant 2');
    // A new look after the rows arrived: an end that is still in view loads again.
    await waitFor(() => expect(observers.filter((each) => each.live)).toHaveLength(1));
    show();
    await screen.findByText('Lieferant 3');
    await waitFor(() => expect(screen.queryByTestId('receipts-more')).not.toBeInTheDocument());
    expect(observers.every((each) => !each.live)).toBe(true);
    expect(api.callsTo('POST /api/commands/receipt.list').map((call) => call.body.afterId)).toEqual([undefined, '1', '2']);
  });
});

describe('the receipt search and the tabs "Übernommen" and "Alle" (ADR-0067)', () => {
  const lastBody = (api: ReturnType<typeof mockApi>) => api.callsTo('POST /api/commands/receipt.list').at(-1)?.body;
  const box = () => screen.getByRole('searchbox', { name: 'Suchen' });

  it('lists the imported receipts in their own tab, and every status with its name under "Alle"', async () => {
    const user = userEvent.setup();
    const api = mockApi(routes((body) => (body.status === 'imported' ? page([receipt('1', { status: 'imported' })]) : page([receipt('1', { status: 'imported' }), receipt('2', { status: 'ready' })]))));
    const { history } = renderApp('/receipts?status=imported');
    await screen.findByText('Lieferant 1');
    expect(lastBody(api)).toMatchObject({ status: 'imported' });
    expect(screen.queryByTestId('status-marker')).not.toBeInTheDocument();
    expect(screen.getAllByRole('tab').map((tab) => tab.textContent)).toEqual(['Eingang', 'Zu prüfen', 'Bereit', 'Entwurf', 'Gebucht', 'Übernommen', 'Abgelehnt', 'Alle']);
    await user.click(screen.getByRole('tab', { name: 'Alle' }));
    await screen.findByText('Lieferant 2');
    expect(history.location.search).toContain('status=all');
    expect(lastBody(api).status).toBeUndefined();
    expect(screen.getAllByTestId('status-marker').map((marker) => marker.textContent)).toEqual(['Übernommen', 'Bereit zum Buchen']);
    screen.getByRole('tab', { name: 'Alle' }).focus();
    await user.keyboard('{ArrowRight}');
    await waitFor(() => expect(history.location.search).toContain('status=inbox'));
  });

  it('writes the search into the address, sends it, and keeps it when the tab changes', async () => {
    const user = userEvent.setup();
    const api = mockApi(routes(() => page([receipt('1')])));
    const { history } = renderApp('/receipts?status=booked&min=100');
    await screen.findByText('Lieferant 1');
    await user.type(box(), 'hofer 48');
    await waitFor(() => expect(lastBody(api)).toMatchObject({ search: 'hofer 48', status: 'booked', amountFrom: 100 }));
    expect(new URLSearchParams(history.location.search).get('q')).toBe('hofer 48');
    await user.click(screen.getByRole('tab', { name: 'Übernommen' }));
    await waitFor(() => expect(lastBody(api)).toMatchObject({ status: 'imported', search: 'hofer 48' }));
    expect(box()).toHaveValue('hofer 48');
    await user.clear(box());
    await waitFor(() => expect(history.location.search).not.toContain('q='));
    expect(history.location.search).toContain('status=imported');
    expect(lastBody(api).search).toBeUndefined();
  });

  it('offers to search all receipts when a tab finds nothing, keeping search and filters', async () => {
    const user = userEvent.setup();
    const api = mockApi(routes((body) => (body.status === undefined ? page([receipt('7', { status: 'imported' })]) : page([]))));
    const { history } = renderApp('/receipts?status=booked&q=hofer&period=2026-03');
    const link = await screen.findByTestId('search-all');
    expect(box()).toHaveValue('hofer');
    await user.click(link);
    await screen.findByText('Lieferant 7');
    expect(history.location.search).toContain('status=all');
    expect(history.location.search).toContain('q=hofer');
    expect(history.location.search).toContain('period=2026-03');
    expect(lastBody(api)).toMatchObject({ search: 'hofer', from: '2026-03-01' });
    expect(screen.queryByTestId('search-all')).not.toBeInTheDocument();
  });

  it('says that nothing was found, without the link, under "Alle"', async () => {
    mockApi(routes(() => page([])));
    renderApp('/receipts?status=all&q=nichts');
    expect(await screen.findByTestId('receipts-search-empty')).toHaveTextContent('Keine Belege gefunden.');
    expect(screen.queryByTestId('search-all')).not.toBeInTheDocument();
  });
});

describe('the tab "Entwurf"', () => {
  const drafted = receipt('1', { status: 'ready', journalEntryId: 'e-draft' });

  it('asks for the ready receipts with a draft, "Bereit" for those without', async () => {
    const user = userEvent.setup();
    const api = mockApi(routes(() => page([])));
    renderApp('/receipts?status=drafted');
    expect(await screen.findByTestId('receipts-empty')).toHaveTextContent('Keine Belege mit Buchungsentwurf');
    expect(api.callsTo('POST /api/commands/receipt.list').at(-1)?.body).toMatchObject({ status: 'ready', bookingDraft: true });
    await user.click(screen.getByRole('tab', { name: 'Bereit' }));
    await waitFor(() => expect(api.callsTo('POST /api/commands/receipt.list').at(-1)?.body).toMatchObject({ status: 'ready', bookingDraft: false }));
  });

  it('marks a receipt with a draft as "Entwurf" among all receipts', async () => {
    const api = mockApi(routes(() => page([drafted, receipt('2', { status: 'ready' })])));
    renderApp('/receipts?status=all');
    await screen.findByText('Lieferant 1');
    const markers = screen.getAllByTestId('status-marker');
    expect(markers.map((marker) => [marker.textContent, marker.getAttribute('data-status')])).toEqual([['Entwurf', 'drafted'], ['Bereit zum Buchen', 'ready']]);
    expect(api.callsTo('POST /api/commands/receipt.list').at(-1)?.body.bookingDraft).toBeUndefined();
  });
});
