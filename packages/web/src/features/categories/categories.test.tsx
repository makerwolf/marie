import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { mockApi, ok, sessionView, signedInRoutes, type Handler } from '../../test/mockApi';
import { renderApp } from '../../test/render';
import { archivedSummary, categoriesOf, filterCategories } from './categoriesModel';

afterEach(() => vi.unstubAllGlobals());

const base = { kind: 'expense', active: true, systemRole: null, defaultTaxCode: null, deductibleBp: 10_000, visibleInSimpleMode: true, parentId: null, imported: false, defaultPrivateShareBp: null, defaultPrivateShareNote: null, reportsAs: null };
const TELECOM = { ...base, id: 'a-tel', key: '6300', name: 'Telefon und Internet', templateKey: 'AT:ea.telecom', defaultPrivateShareBp: 2000, defaultPrivateShareNote: 'geschätzt', defaultTaxCode: 'AT:vat.standard' };
const OTHER = { ...base, id: 'a-other', key: '7690', name: 'Sonstige Ausgaben', templateKey: 'AT:ea.other_expenses' };
const MEALS = { ...base, id: 'a-meals', key: '7300', name: 'Bewirtungsspesen', templateKey: 'AT:ea.meals', deductibleBp: 5000 };
const OWN = { ...base, id: 'a-own', key: '7999', name: 'Übernachtung Österreich', templateKey: null, imported: true };
const OLD = { ...base, id: 'a-old', key: '7001', name: 'Alte Kategorie', templateKey: 'AT:ea.old', active: false, defaultPrivateShareBp: 1000 };
const INCOME = { ...base, id: 'a-inc', key: '4000', name: 'Erlöse', kind: 'income', templateKey: 'AT:ea.revenue' };
const BANK = { ...base, id: 'a-bank', key: '2800', name: 'Bank', kind: 'asset', systemRole: 'bank', templateKey: null };
const PRIVATE = { ...base, id: 'a-priv', key: '9600', name: 'Privat', kind: 'equity', systemRole: 'private', templateKey: null };

const ALL_SCOPES = ['ledger:read', 'ledger:write', 'ledger:post'];

function setup(scopes = ALL_SCOPES, accounts: Record<string, unknown>[] = [TELECOM, OTHER, MEALS, OWN, OLD, INCOME, BANK, PRIVATE]) {
  let list = accounts;
  const sent: Record<string, unknown>[] = [];
  const routes: Record<string, Handler> = {
    'GET /api/auth/session': () => ok(sessionView({ scopes })),
    'POST /api/commands/account.list': () => ok({ accounts: list }),
    'POST /api/commands/account.set_private_share_default': (call) => {
      sent.push({ command: 'share', ...call.body });
      list = list.map((account) => (account['id'] === call.body.accountId ? { ...account, defaultPrivateShareBp: call.body.shareBp, defaultPrivateShareNote: call.body.shareBp === null ? null : (call.body.note ?? null) } : account));
      return ok({ accountId: call.body.accountId, defaultPrivateShareBp: call.body.shareBp, defaultPrivateShareNote: call.body.note ?? null });
    },
    'POST /api/commands/account.set_report_category': (call) => {
      sent.push({ command: 'report', ...call.body });
      list = list.map((account) => (account['id'] === call.body.accountId ? { ...account, reportsAs: call.body.reportsAs } : account));
      return ok({ accountId: call.body.accountId, reportsAs: call.body.reportsAs });
    },
  };
  mockApi(signedInRoutes(routes));
  return { sent };
}

/** The button that opens and closes a row: the only one with `aria-expanded`. */
const toggleOf = (row: HTMLElement): HTMLElement => {
  const toggle = within(row).getAllByRole('button').find((button) => button.hasAttribute('aria-expanded'));
  if (toggle === undefined) throw new Error('no toggle');
  return toggle;
};

const rowOf = async (name: string): Promise<HTMLElement> => {
  const rows = await screen.findAllByTestId('category-row');
  const row = rows.find((candidate) => toggleOf(candidate).textContent?.includes(name) === true);
  if (row === undefined) throw new Error(`no row ${name}`);
  return row;
};

describe('the model', () => {
  it('lists expense accounts without a system role only, and filters with folded accents', () => {
    const all = categoriesOf([TELECOM, INCOME, BANK, PRIVATE, OWN, OLD] as never);
    expect(all.map((account) => account.id)).toEqual(['a-tel', 'a-own', 'a-old']);
    expect(filterCategories(all, { query: 'ubernachtung', onlyWithDefault: false, showArchived: false }).map((a) => a.id)).toEqual(['a-own']);
    expect(filterCategories(all, { query: '', onlyWithDefault: false, showArchived: false }).map((a) => a.id)).toEqual(['a-tel', 'a-own']);
    expect(filterCategories(all, { query: '', onlyWithDefault: true, showArchived: true }).map((a) => a.id)).toEqual(['a-tel', 'a-old']);
    expect(filterCategories(all, { query: '7001', onlyWithDefault: false, showArchived: true }).map((a) => a.id)).toEqual(['a-old']);
    expect(archivedSummary(all)).toEqual({ archived: 1, archivedWithDefault: 1 });
  });
});

describe('settings: categories', () => {
  it('is linked from the settings and lists the expense categories with marks and summary', async () => {
    setup();
    const user = userEvent.setup();
    renderApp('/settings');
    await user.click(await screen.findByTestId('categories-link'));
    expect(await screen.findAllByTestId('category-row')).toHaveLength(4);
    expect(screen.queryByText('Erlöse')).toBeNull();
    expect(screen.queryByText('Bank')).toBeNull();
    expect(screen.queryByText('Alte Kategorie')).toBeNull();
    const own = await rowOf('Übernachtung');
    expect(within(own).getByText('Eigene')).toBeInTheDocument();
    expect(within(own).getByText('Importiert')).toBeInTheDocument();
    expect(within(own).getByTestId('category-summary')).toHaveTextContent('Keine Vorgabe · Nicht zugeordnet');
    expect(within(await rowOf('Telefon')).getByTestId('category-summary')).toHaveTextContent(/Privatanteil 20\s%/u);
    expect(screen.getByTestId('categories-future-note')).toHaveTextContent('ändert keinen Beleg');
  });

  it('filters by search and by "Nur mit Vorgabe", and shows archived ones on a switch with a count', async () => {
    setup();
    const user = userEvent.setup();
    renderApp('/settings/categories');
    await screen.findAllByTestId('category-row');
    await user.type(screen.getByLabelText(/Name oder Nummer/u), 'ubernacht');
    expect(screen.getAllByTestId('category-row')).toHaveLength(1);
    await user.clear(screen.getByLabelText(/Name oder Nummer/u));
    await user.type(screen.getByLabelText(/Name oder Nummer/u), 'zzz');
    expect(screen.getByTestId('categories-empty')).toHaveTextContent('Keine Kategorie passt');
    await user.clear(screen.getByLabelText(/Name oder Nummer/u));
    await user.click(screen.getByLabelText('Nur mit Vorgabe'));
    expect(screen.getAllByTestId('category-row')).toHaveLength(1);
    expect(screen.getByTestId('categories-archived-count')).toHaveTextContent('1 archivierte Kategorie, davon 1 mit Vorgabe.');
    await user.click(screen.getByRole('switch', { name: 'Archivierte anzeigen' }));
    expect(screen.getAllByTestId('category-row')).toHaveLength(2);
    const old = await rowOf('Alte Kategorie');
    expect(within(old).getByText('Archiviert')).toBeInTheDocument();
    await user.click(toggleOf(old));
    expect(within(old).getByTestId('category-archived-default')).toHaveTextContent('wirkt wieder, sobald die Kategorie aktiv ist');
  });

  it('offers no archived switch when no category is archived', async () => {
    setup(ALL_SCOPES, [TELECOM]);
    renderApp('/settings/categories');
    await screen.findAllByTestId('category-row');
    expect(screen.queryByRole('switch')).toBeNull();
  });

  it('shows the usual tax code and the deductible share when they matter', async () => {
    setup();
    const user = userEvent.setup();
    renderApp('/settings/categories');
    const tel = await rowOf('Telefon');
    await user.click(toggleOf(tel));
    expect(within(tel).getByText('20 % Normalsteuersatz')).toBeInTheDocument();
    expect(within(tel).queryByText('Abzugsfähiger Anteil')).toBeNull();
    const meals = await rowOf('Bewirtungsspesen');
    await user.click(toggleOf(meals));
    expect(within(meals).getByText('Abzugsfähiger Anteil')).toBeInTheDocument();
  });

  it('sets, changes and removes the preset share, and keeps unsaved input while collapsed', async () => {
    const { sent } = setup();
    const user = userEvent.setup();
    renderApp('/settings/categories');
    let row = await rowOf('Sonstige Ausgaben');
    const toggle = toggleOf(row);
    expect(toggle).toHaveAttribute('aria-expanded', 'false');
    await user.click(toggle);
    expect(toggle).toHaveAttribute('aria-expanded', 'true');
    expect(within(row).queryByRole('button', { name: /Vorgabe entfernen/u })).toBeNull();
    await user.type(within(row).getByLabelText('Privatanteil in Prozent'), '12,5');
    await user.click(toggle);
    await user.click(toggle);
    expect(within(row).getByLabelText('Privatanteil in Prozent')).toHaveValue('12,5');
    await user.type(within(row).getByLabelText('Wie ermittelt?'), 'geschätzt');
    await user.click(within(row).getByRole('button', { name: 'Vorgabe speichern: Sonstige Ausgaben' }));
    await waitFor(() => expect(sent).toContainEqual({ command: 'share', accountId: 'a-other', shareBp: 1250, note: 'geschätzt' }));
    row = await rowOf('Sonstige Ausgaben');
    expect(await within(row).findByRole('status')).toHaveTextContent('Vorgabe für „Sonstige Ausgaben“ gespeichert.');
    await waitFor(() => expect(within(row).getByTestId('category-summary')).toHaveTextContent(/12,5\s%/u));

    const percent = within(row).getByLabelText('Privatanteil in Prozent');
    await user.clear(percent);
    await user.type(percent, '30');
    await user.click(within(row).getByRole('button', { name: 'Vorgabe speichern: Sonstige Ausgaben' }));
    await waitFor(() => expect(sent).toContainEqual({ command: 'share', accountId: 'a-other', shareBp: 3000, note: 'geschätzt' }));

    await user.click(within(row).getByRole('button', { name: 'Vorgabe entfernen: Sonstige Ausgaben' }));
    await waitFor(() => expect(sent).toContainEqual({ command: 'share', accountId: 'a-other', shareBp: null }));
    await waitFor(() => expect(within(row).getByTestId('category-summary')).toHaveTextContent('Keine Vorgabe'));
    expect(within(row).queryByRole('button', { name: /Vorgabe entfernen/u })).toBeNull();
  });

  it('refuses a wrong percentage before anything is sent', async () => {
    const { sent } = setup();
    const user = userEvent.setup();
    renderApp('/settings/categories');
    const row = await rowOf('Sonstige Ausgaben');
    await user.click(toggleOf(row));
    await user.type(within(row).getByLabelText('Privatanteil in Prozent'), '120');
    expect(within(row).getByText(/größer als 0 und höchstens 100/u)).toBeInTheDocument();
    expect(within(row).getByRole('button', { name: 'Vorgabe speichern: Sonstige Ausgaben' })).toBeDisabled();
    expect(sent).toEqual([]);
  });

  it('assigns an own category to a category of the annual report and takes it back; a template category has no such section', async () => {
    const { sent } = setup();
    const user = userEvent.setup();
    renderApp('/settings/categories');
    const tel = await rowOf('Telefon');
    await user.click(toggleOf(tel));
    expect(within(tel).queryByTestId('category-report')).toBeNull();

    const own = await rowOf('Übernachtung');
    await user.click(toggleOf(own));
    await user.selectOptions(within(own).getByLabelText('Zählt als'), 'AT:ea.other_expenses');
    await user.click(within(own).getByRole('button', { name: 'Zuordnen: Übernachtung Österreich' }));
    await waitFor(() => expect(sent).toContainEqual({ command: 'report', accountId: 'a-own', reportsAs: 'AT:ea.other_expenses' }));
    await waitFor(() => expect(within(own).getByTestId('category-summary')).toHaveTextContent('zählt als Sonstige Ausgaben'));
    expect(within(own).getByRole('link', { name: 'Jahresabschluss öffnen' })).toHaveAttribute('href', '/year-end');

    await user.click(within(own).getByRole('button', { name: 'Zuordnung zurücknehmen: Übernachtung Österreich' }));
    await waitFor(() => expect(sent).toContainEqual({ command: 'report', accountId: 'a-own', reportsAs: null }));
    await waitFor(() => expect(within(own).getByTestId('category-summary')).toHaveTextContent('Nicht zugeordnet'));
  });

  it('is read-only without ledger:post: values as text, no fields, no buttons', async () => {
    setup(['ledger:read']);
    const user = userEvent.setup();
    renderApp('/settings/categories');
    const tel = await rowOf('Telefon');
    await user.click(toggleOf(tel));
    expect(within(tel).getByText(/Vorgabe: 20\s%/u)).toBeInTheDocument();
    expect(within(tel).getByText(/ermittelt: geschätzt/u)).toBeInTheDocument();
    expect(within(tel).queryByLabelText('Privatanteil in Prozent')).toBeNull();
    const own = await rowOf('Übernachtung');
    await user.click(toggleOf(own));
    expect(within(own).queryByRole('combobox')).toBeNull();
    expect(screen.queryByRole('button', { name: /Vorgabe speichern|Zuordnen/u })).toBeNull();
  });
});
