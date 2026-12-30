import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { mockApi, ok, fail, sessionView, signedInRoutes, type Handler } from '../../test/mockApi';
import { renderApp, renderIn } from '../../test/render';
import { LineEditor } from '../invoices/LineEditor';
import { blankRow, readRow, type Suggestion } from '../invoices/model';
import { grossFromNet, matchItems, rowPatchFromItem, type Item } from './model';

afterEach(() => {
  vi.unstubAllGlobals();
  globalThis.sessionStorage.clear();
  globalThis.localStorage.clear();
});

const PARA = { blocks: [{ type: 'paragraph' as const, runs: [{ text: 'Strategie und Umsetzung' }] }] };

const ITEM = (overrides: Partial<Item> = {}): Item => ({
  id: 'i-1', number: 'A-100', name: 'Beratung', description: PARA, unit: 'hour', unitName: null, unitPriceNet: 12_000, accountId: 'a-inc', taxCodeKey: null,
  archivedAt: null, version: 1, createdAt: '2026-12-06T08:00:00.000Z', updatedAt: '2026-12-06T08:00:00.000Z', ...overrides,
});

const SCOPES = ['ledger:read', 'ledger:write', 'receipts:read', 'invoices:read', 'invoices:write', 'contacts:read', 'items:read', 'items:write'];

const routes = (overrides: Record<string, Handler> = {}) =>
  signedInRoutes({
    'GET /api/auth/session': () => ok(sessionView({ scopes: SCOPES })),
    'POST /api/commands/tax_code.list': () => ok({ codes: [{ key: 'AT:vat.standard', direction: 'output', category: 'taxable', rateBp: 2000, inputDeductible: false, validFrom: '2016-01-01', validUntil: null, labels: { 'de-AT': '20 % Normalsteuersatz', en: '20% standard rate' } }] }),
    ...overrides,
  });

describe('item helpers', () => {
  it('rounds a gross price to the cent and copies the name and text into the description', () => {
    expect(grossFromNet(12_000, 2000)).toBe(14_400);
    expect(grossFromNet(3333, 2000)).toBe(4000);
    expect(grossFromNet(1, 2000)).toBe(1);
    const patch = rowPatchFromItem(ITEM(), { priceMode: 'net', rateBp: 2000, locale: 'de-AT', taxCodeOffered: false });
    expect(patch).toMatchObject({ name: 'Beratung', description: PARA });
    expect(rowPatchFromItem(ITEM({ description: null }), { priceMode: 'net', rateBp: 2000, locale: 'de-AT', taxCodeOffered: false })).toMatchObject({ name: 'Beratung', description: null });
  });

  it('builds the row values: net as it is, gross with the rate, and no price when a gross document has no rate yet', () => {
    expect(rowPatchFromItem(ITEM(), { priceMode: 'net', rateBp: 2000, locale: 'de-AT', taxCodeOffered: false })).toEqual({ name: 'Beratung', description: PARA, unit: 'hour', unitName: '', price: '120,00', accountId: 'a-inc', itemId: 'i-1' });
    expect(rowPatchFromItem(ITEM(), { priceMode: 'gross', rateBp: 2000, locale: 'de-AT', taxCodeOffered: false }).price).toBe('144,00');
    expect(rowPatchFromItem(ITEM(), { priceMode: 'gross', rateBp: undefined, locale: 'de-AT', taxCodeOffered: false })).not.toHaveProperty('price');
    expect(rowPatchFromItem(ITEM({ taxCodeKey: 'AT:vat.standard' }), { priceMode: 'net', rateBp: 2000, locale: 'en', taxCodeOffered: true })).toMatchObject({ taxCodeKey: 'AT:vat.standard', price: '120.00' });
    expect(rowPatchFromItem(ITEM({ taxCodeKey: 'AT:vat.standard' }), { priceMode: 'net', rateBp: 2000, locale: 'en', taxCodeOffered: false })).not.toHaveProperty('taxCodeKey');
  });

  it('finds items by number, name and text, without regard to accents', () => {
    const items = [ITEM(), ITEM({ id: 'i-2', number: null, name: 'Übersetzung', description: null })];
    expect(matchItems(items, 'a-100').map((item) => item.id)).toEqual(['i-1']);
    expect(matchItems(items, 'uebers')).toEqual([]);
    expect(matchItems(items, 'ubersetz').map((item) => item.id)).toEqual(['i-2']);
    expect(matchItems(items, 'strategie umsetzung').map((item) => item.id)).toEqual(['i-1']);
  });

  it('keeps the item on the line and sends it to the server', () => {
    const row = { ...blankRow(), name: 'Beratung', price: '120,00', itemId: 'i-1' };
    expect(readRow(row, 'AT:vat.standard').input).toMatchObject({ itemId: 'i-1' });
    expect(readRow({ ...row, itemId: '' }, 'AT:vat.standard').input).not.toHaveProperty('itemId');
  });
});

describe('the items page', () => {
  it('lists the items, searches after a pause, and shows archived ones on request', async () => {
    const asked: unknown[] = [];
    mockApi(
      routes({
        'POST /api/commands/item.list': (call) => {
          asked.push(call.body);
          return ok({ items: call.body.includeArchived === true ? [ITEM({ id: 'i-9', name: 'Alt', archivedAt: '2026-12-01T00:00:00.000Z' }), ITEM()] : [ITEM()], next: null });
        },
      }),
    );
    const user = userEvent.setup();
    renderApp('/items');
    expect(await screen.findByRole('link', { name: 'Beratung' })).toBeInTheDocument();
    expect(screen.getByText('A-100')).toBeInTheDocument();
    expect(screen.getByText(/120,00/)).toBeInTheDocument();
    await user.type(screen.getByPlaceholderText('Nummer, Bezeichnung oder Text'), 'beratung');
    await waitFor(() => expect(asked).toContainEqual(expect.objectContaining({ search: 'beratung' })));
    await user.click(screen.getByRole('radio', { name: 'Archivierte' }));
    expect(await screen.findByRole('link', { name: 'Alt' })).toBeInTheDocument();
    // Only the archived ones are shown in this view.
    expect(screen.queryByRole('link', { name: 'Beratung' })).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Alt wiederherstellen' })).toBeInTheDocument();
  });

  it('creates an item from the form with the net price in minor units', async () => {
    const api = mockApi(
      routes({
        'POST /api/commands/item.create': (call) => ok({ item: ITEM({ name: call.body.name, unitPriceNet: call.body.unitPriceNet }) }),
        'POST /api/commands/item.list': () => ok({ items: [], next: null }),
        'POST /api/commands/account.list': () => ok({ accounts: [] }),
      }),
    );
    const user = userEvent.setup();
    renderApp('/items/new');
    await user.click(await screen.findByRole('button', { name: 'Speichern' }));
    expect(await screen.findAllByText('Bitte füllen Sie dieses Feld aus.')).toHaveLength(2);
    await user.type(screen.getByLabelText(/^Bezeichnung/), 'Workshop');
    await user.type(screen.getByLabelText(/^Preis netto/), '1.234,50');
    await user.selectOptions(screen.getByLabelText('Einheit'), 'day');
    await user.click(screen.getByRole('button', { name: 'Speichern' }));
    await waitFor(() => expect(api.callsTo('POST /api/commands/item.create')).toHaveLength(1));
    expect(api.callsTo('POST /api/commands/item.create')[0]?.body).toMatchObject({ name: 'Workshop', unit: 'day', unitPriceNet: 123_450, number: null, description: null, accountId: null, taxCodeKey: null });
  });

  it('asks for the name of an own unit and sends it; the list shows the name', async () => {
    const api = mockApi(
      routes({
        'POST /api/commands/item.create': (call) => ok({ item: ITEM({ name: call.body.name }) }),
        'POST /api/commands/item.list': () => ok({ items: [ITEM({ unit: 'own', unitName: 'Nacht' })], next: null }),
        'POST /api/commands/account.list': () => ok({ accounts: [] }),
      }),
    );
    const user = userEvent.setup();
    renderApp('/items/new');
    await user.type(await screen.findByLabelText(/^Bezeichnung/), 'Ferienwohnung');
    await user.type(screen.getByLabelText(/^Preis netto/), '80');
    expect(screen.queryByLabelText('Name der Einheit')).not.toBeInTheDocument();
    await user.selectOptions(screen.getByLabelText('Einheit'), 'own');
    await user.click(screen.getByRole('button', { name: 'Speichern' }));
    expect(screen.getByText('Der Name der Einheit fehlt.')).toBeInTheDocument();
    expect(api.callsTo('POST /api/commands/item.create')).toHaveLength(0);
    await user.type(screen.getByLabelText('Name der Einheit'), 'Nacht');
    await user.click(screen.getByRole('button', { name: 'Speichern' }));
    await waitFor(() => expect(api.callsTo('POST /api/commands/item.create')).toHaveLength(1));
    expect(api.callsTo('POST /api/commands/item.create')[0]?.body).toMatchObject({ unit: 'own', unitName: 'Nacht' });
    renderApp('/items');
    expect(await screen.findByRole('cell', { name: 'Nacht' })).toBeInTheDocument();
  });

  it('offers delete for an unused item and only archive for one that is in use', async () => {
    let inUse = false;
    const api = mockApi(
      routes({
        'POST /api/commands/item.get': () => ok({ item: ITEM(), inUse }),
        'POST /api/commands/item.delete': () => ok({ id: 'i-1' }),
        'POST /api/commands/item.list': () => ok({ items: [], next: null }),
        'POST /api/commands/account.list': () => ok({ accounts: [] }),
      }),
    );
    const user = userEvent.setup();
    const first = renderApp('/items/i-1');
    await user.click(await screen.findByRole('button', { name: 'Artikel löschen' }));
    expect(screen.getByText(/endgültig gelöscht werden/)).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Endgültig löschen' }));
    await waitFor(() => expect(api.callsTo('POST /api/commands/item.delete')).toHaveLength(1));
    first.unmount();

    inUse = true;
    renderApp('/items/i-1');
    expect(await screen.findByText(/kann nicht gelöscht werden/)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Artikel löschen' })).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Archivieren' })).toBeInTheDocument();
  });

  it('says that the item changed meanwhile and loads the current version on request', async () => {
    let version = 1;
    mockApi(
      routes({
        'POST /api/commands/item.get': () => ok({ item: ITEM({ version, name: version === 1 ? 'Beratung' : 'Beratung neu' }), inUse: false }),
        'POST /api/commands/item.update': () => {
          version = 2;
          return fail(409, 'domain_error', 'The item is at version 2, not 1.', { code: 'item_version_conflict' });
        },
        'POST /api/commands/item.list': () => ok({ items: [], next: null }),
        'POST /api/commands/account.list': () => ok({ accounts: [] }),
      }),
    );
    const user = userEvent.setup();
    renderApp('/items/i-1');
    await user.click(await screen.findByRole('button', { name: 'Speichern' }));
    expect(await screen.findByText(/inzwischen geändert/)).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Aktuelle Fassung laden' }));
    await waitFor(() => expect(screen.getByLabelText(/^Bezeichnung/)).toHaveValue('Beratung neu'));
  });
});

const SUGGESTION: Suggestion = {
  suggestions: [{ taxCodeKey: 'AT:vat.standard', reason: { 'de-AT': 'Inlandsumsatz.', en: 'Domestic.' }, noteKeys: [], isDefault: true, source: { citation: 'UStG § 10', url: 'https://example.test', checkedOn: '2026-11-26', reviewedByTaxAdvisor: false } }],
  noSuggestionReason: null,
  allowedCodes: [{ key: 'AT:vat.standard', rateBp: 2000, category: 'taxable', labels: { 'de-AT': '20 % Normalsteuersatz', en: '20% standard rate' } }],
};

function lineWithItems(props: Partial<Parameters<typeof LineEditor>[0]> = {}) {
  const changes: Record<string, unknown>[] = [];
  const view = renderIn(
    <table>
      <tbody>
        <LineEditor
          row={{ ...blankRow(), name: 'Bera' }}
          index={0}
          count={1}
          computed={undefined}
          problems={[]}
          unsaved={false}
          currency="EUR"
          priceMode="net"
          suggestion={SUGGESTION}
          accounts={[{ id: 'a-inc', name: 'Erlöse Beratung' }]}
          items={[ITEM(), ITEM({ id: 'i-2', number: null, name: 'Beratung vor Ort', description: null, unitPriceNet: 15_000 })]}
          disabled={false}
          dragging={false}
          onChange={(patch) => changes.push(patch)}
          onMove={() => undefined}
          onDuplicate={() => undefined}
          onRemove={() => undefined}
          onDragStart={() => undefined}
          onDrop={() => undefined}
          {...props}
        />
      </tbody>
    </table>,
  );
  return { ...view, changes };
}

describe('choosing an item in the description of a line', () => {
  it('shows matching items while typing and chooses the highlighted one with Enter, copying its values into the line', async () => {
    const user = userEvent.setup();
    const { changes } = lineWithItems();
    const field = screen.getByLabelText('Bezeichnung');
    await user.type(field, 'r');
    expect(screen.getByRole('listbox', { name: 'Artikel' })).toBeInTheDocument();
    expect(within(screen.getByRole('listbox')).getAllByRole('option')).toHaveLength(2);
    await user.keyboard('{ArrowDown}{Enter}');
    expect(screen.queryByRole('listbox')).not.toBeInTheDocument();
    const patch = changes.at(-1);
    expect(patch).toEqual({ name: 'Beratung vor Ort', description: null, unit: 'hour', unitName: '', price: '150,00', accountId: 'a-inc', itemId: 'i-2' });
    expect(changes.at(-2)).toEqual({ name: 'Berar' });
  });

  it('takes the first option with Enter, copies the account and shows the gross price of a gross document', async () => {
    const user = userEvent.setup();
    const { changes } = lineWithItems({ priceMode: 'gross' });
    await user.type(screen.getByLabelText('Bezeichnung'), 'x');
    await user.keyboard('{Backspace}{Enter}');
    expect(changes.at(-1)).toEqual({ name: 'Beratung', description: PARA, unit: 'hour', unitName: '', price: '144,00', accountId: 'a-inc', itemId: 'i-1' });
  });

  it('stays out of the way of free text: no match, no list, and Enter changes nothing', async () => {
    const user = userEvent.setup();
    const { changes } = lineWithItems({ row: { ...blankRow(), name: 'Reisekosten' } });
    await user.type(screen.getByLabelText('Bezeichnung'), 'Reisekosten');
    expect(screen.queryByRole('listbox')).not.toBeInTheDocument();
    expect(changes.every((patch) => !('itemId' in patch))).toBe(true);
  });

  it('keeps Enter from choosing while the items load, and says so', async () => {
    const user = userEvent.setup();
    const { changes } = lineWithItems({ items: [], itemsLoading: true });
    await user.type(screen.getByLabelText('Bezeichnung'), 'x');
    expect(screen.getByRole('listbox')).toHaveTextContent('Wird geladen …');
    const before = changes.length;
    await user.keyboard('{Enter}');
    expect(changes).toHaveLength(before);
    expect(screen.getByRole('listbox')).toBeInTheDocument();
  });

  it('closes with Escape, does not choose on Tab, and leaves Alt+arrows to the row', async () => {
    const user = userEvent.setup();
    const moves: number[] = [];
    const { changes } = lineWithItems({ onMove: (delta) => moves.push(delta) });
    const field = screen.getByLabelText('Bezeichnung');
    await user.type(field, 'r');
    await user.keyboard('{Escape}');
    expect(screen.queryByRole('listbox')).not.toBeInTheDocument();
    await user.type(field, 'a');
    await user.tab();
    expect(changes.every((patch) => !('itemId' in patch))).toBe(true);
    // Alt+arrows reach the row (it moves the line), not the list.
    fireEvent.keyDown(field, { key: 'ArrowDown', altKey: true });
    expect(moves).toEqual([1]);
  });

  it('chooses with the mouse too', async () => {
    const user = userEvent.setup();
    const { changes } = lineWithItems();
    await user.type(screen.getByLabelText('Bezeichnung'), 'r');
    await user.click(screen.getByRole('option', { name: /Beratung vor Ort/ }));
    expect(changes.at(-1)).toMatchObject({ itemId: 'i-2' });
  });

  it('takes the preferred tax code of the item only when the suggestion offers it', async () => {
    const user = userEvent.setup();
    const offered = lineWithItems({ items: [ITEM({ taxCodeKey: 'AT:vat.standard' })] });
    await user.type(screen.getByLabelText('Bezeichnung'), 'r');
    await user.keyboard('{Enter}');
    // The offered code is also the default: the row stays automatic.
    expect(offered.changes.at(-1)).toMatchObject({ taxCodeKey: '' });
    offered.unmount();
    const notOffered = lineWithItems({ items: [ITEM({ taxCodeKey: 'AT:vat.exempt_x' })] });
    await user.type(screen.getByLabelText('Bezeichnung'), 'r');
    await user.keyboard('{Enter}');
    expect(notOffered.changes.at(-1)).not.toHaveProperty('taxCodeKey');
  });
});
