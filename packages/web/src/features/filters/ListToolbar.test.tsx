import { screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useState } from 'react';
import { describe, expect, it, vi } from 'vitest';
import { renderIn } from '../../test/render';
import type { ListFilterBarOptions } from './barOptions';
import { DroppedNotice, FilteredEmpty, FilterCurrencyNote, ListFilterChips } from './ListFilterChips';
import { ListToolbar } from './ListToolbar';
import type { ListFilters, SecondDate } from './listFilters';
import { PERIOD_THIS_YEAR } from './period';

const TODAY = '2026-12-13';
const OPTIONS: ListFilterBarOptions = {
  dateLabel: 'Belegdatum',
  dateFields: ['payment', 'supply'],
  directions: ['in', 'out'],
  directionLabels: { in: 'Eingang', out: 'Ausgang' },
  amount: true,
  missing: true,
};

function Harness({ initial = { period: { kind: 'all' } }, options = OPTIONS, secondDates }: { initial?: ListFilters; options?: ListFilterBarOptions; secondDates?: readonly SecondDate[] | undefined }) {
  const [value, setValue] = useState<ListFilters>(initial);
  return (
    <>
      <ListToolbar filters={{ value, onChange: setValue, options, secondDates, today: TODAY }} />
      <output data-testid="value">{JSON.stringify(value)}</output>
    </>
  );
}
const current = (): ListFilters => JSON.parse(screen.getByTestId('value').textContent ?? '{}') as ListFilters;

describe('the toolbar', () => {
  it('chooses a relative period, and "Alle" again', async () => {
    const user = userEvent.setup();
    renderIn(<Harness />);
    await user.selectOptions(screen.getByLabelText('Zeitraum'), 'Dieses Quartal');
    expect(current().period).toEqual({ kind: 'preset', preset: 'thisQuarter' });
    expect(within(screen.getByTestId('list-filter-chips')).getByText('Dieses Quartal')).toBeInTheDocument();
    await user.selectOptions(screen.getByLabelText('Zeitraum'), 'Alle Zeiträume');
    expect(current().period).toEqual({ kind: 'all' });
  });

  it('picks a named month of an earlier year with the keyboard-usable selects', async () => {
    const user = userEvent.setup();
    renderIn(<Harness />);
    await user.selectOptions(screen.getByLabelText('Zeitraum'), 'Bestimmter Monat …');
    expect(current().period).toEqual({ kind: 'month', year: 2026, month: 12 });
    await user.selectOptions(screen.getByLabelText('Jahr'), '2025');
    await user.selectOptions(screen.getByLabelText('Monat'), 'März');
    expect(current().period).toEqual({ kind: 'month', year: 2025, month: 3 });
    expect(within(screen.getByTestId('list-filter-chips')).getByText('März 2025')).toBeInTheDocument();
  });

  it('picks a named quarter', async () => {
    const user = userEvent.setup();
    renderIn(<Harness />);
    await user.selectOptions(screen.getByLabelText('Zeitraum'), 'Bestimmtes Quartal …');
    expect(current().period).toEqual({ kind: 'quarter', year: 2026, quarter: 4 });
    await user.selectOptions(screen.getByLabelText('Quartal'), '1. Quartal');
    expect(current().period).toEqual({ kind: 'quarter', year: 2026, quarter: 1 });
  });

  it('takes a custom period with one side empty, on leaving the field', async () => {
    const user = userEvent.setup();
    renderIn(<Harness />);
    await user.selectOptions(screen.getByLabelText('Zeitraum'), 'Benutzerdefiniert');
    expect(current().period).toEqual({ kind: 'custom' });
    await user.type(screen.getByLabelText('Zeitraum von'), '1.3.2026');
    // nothing is taken over while it is typed
    expect(current().period).toEqual({ kind: 'custom' });
    await user.tab();
    expect(current().period).toEqual({ kind: 'custom', from: '2026-03-01' });
    expect(within(screen.getByTestId('list-filter-chips')).getByText('ab 01.03.2026')).toBeInTheDocument();
    await user.type(screen.getByLabelText('Zeitraum bis'), '15.3.2026{Enter}');
    expect(current().period).toEqual({ kind: 'custom', from: '2026-03-01', to: '2026-03-15' });
  });

  it('starts "Benutzerdefiniert" from the days that were chosen', async () => {
    const user = userEvent.setup();
    renderIn(<Harness initial={{ period: PERIOD_THIS_YEAR }} />);
    await user.selectOptions(screen.getByLabelText('Zeitraum'), 'Benutzerdefiniert');
    expect(screen.getByLabelText('Zeitraum von')).toHaveValue('01.01.2026');
    expect(screen.getByLabelText('Zeitraum bis')).toHaveValue('31.12.2026');
  });

  it('takes a day chosen in the calendar at once', async () => {
    const user = userEvent.setup();
    renderIn(<Harness initial={{ period: PERIOD_THIS_YEAR }} />);
    await user.selectOptions(screen.getByLabelText('Zeitraum'), 'Benutzerdefiniert');
    await user.click(screen.getByRole('button', { name: 'Kalender öffnen: Zeitraum von' }));
    await user.click(screen.getByRole('button', { name: 'Donnerstag, 15. Jänner 2026' }));
    expect(current().period).toEqual({ kind: 'custom', from: '2026-01-15', to: '2026-12-31' });
    // By keyboard too: Enter belongs to the calendar here, not to the filter.
    screen.getByRole('button', { name: 'Kalender öffnen: Zeitraum bis' }).focus();
    await user.keyboard('{Enter}{ArrowLeft}{Enter}');
    expect(current().period).toEqual({ kind: 'custom', from: '2026-01-15', to: '2026-12-30' });
  });

  it('refuses an end before the start and changes nothing', async () => {
    const user = userEvent.setup();
    renderIn(<Harness initial={{ period: { kind: 'custom', from: '2026-03-10' } }} />);
    await user.type(screen.getByLabelText('Zeitraum bis'), '1.3.2026');
    await user.tab();
    expect(screen.getByText('Das Enddatum liegt vor dem Anfangsdatum.')).toBeInTheDocument();
    expect(current().period).toEqual({ kind: 'custom', from: '2026-03-10' });
  });

  it('offers the date choice only when a second date is offered', async () => {
    const user = userEvent.setup();
    const none = renderIn(<Harness secondDates={[]} />);
    expect(screen.queryByLabelText('Datum')).not.toBeInTheDocument();
    none.unmount();
    renderIn(<Harness secondDates={['payment']} />);
    expect(screen.getByLabelText('Datum')).toHaveDisplayValue('Belegdatum');
    await user.selectOptions(screen.getByLabelText('Datum'), 'Zahlungsdatum');
    expect(current().dateField).toBe('payment');
    expect(screen.getByLabelText('Datum')).toHaveDisplayValue('Zahlungsdatum');
    await user.selectOptions(screen.getByLabelText('Datum'), 'Belegdatum');
    expect(current().dateField).toBeUndefined();
  });

  it('keeps a date from the URL while the profiles load, and drops one the period does not offer', () => {
    const loading = renderIn(<Harness initial={{ period: { kind: 'all' }, dateField: 'payment' }} secondDates={undefined} />);
    expect(current().dateField).toBe('payment');
    expect(screen.getByLabelText('Datum')).toHaveDisplayValue('Zahlungsdatum');
    loading.unmount();
    renderIn(<Harness initial={{ period: { kind: 'all' }, dateField: 'payment' }} secondDates={['supply']} />);
    expect(current().dateField).toBeUndefined();
  });

  it('chooses the direction with the list\'s own words', async () => {
    const user = userEvent.setup();
    renderIn(<Harness />);
    await user.selectOptions(screen.getByLabelText('Richtung'), 'Eingang');
    expect(current().direction).toBe('in');
    expect(within(screen.getByTestId('list-filter-chips')).getByText('Eingang')).toBeInTheDocument();
    await user.selectOptions(screen.getByLabelText('Richtung'), 'Alle');
    expect(current().direction).toBeUndefined();
  });
});

describe('the amount behind "Filter"', () => {
  async function open() {
    const user = userEvent.setup();
    const view = renderIn(<Harness />);
    const more = screen.getByRole('button', { name: 'Filter' });
    expect(more).toHaveAttribute('aria-expanded', 'false');
    expect(screen.getByLabelText('Betrag von', { selector: 'input' })).not.toBeVisible();
    await user.click(more);
    expect(more).toHaveAttribute('aria-expanded', 'true');
    return { user, view };
  }

  it('reads from and to as the other amount fields do', async () => {
    const { user } = await open();
    await user.type(screen.getByLabelText('Betrag von'), '40,00');
    await user.type(screen.getByLabelText('Betrag bis'), '1.250,50{Enter}');
    expect(current()).toMatchObject({ amountFrom: 4000, amountTo: 125_050 });
    expect(screen.getByText('40,00 bis 1.250,50 €')).toBeInTheDocument();
  });

  it('names an exact amount, an open end on either side', async () => {
    const { user } = await open();
    await user.type(screen.getByLabelText('Betrag von'), '49,90');
    await user.type(screen.getByLabelText('Betrag bis'), '49,90{Enter}');
    expect(screen.getByText('genau 49,90 €')).toBeInTheDocument();
    await user.clear(screen.getByLabelText('Betrag bis'));
    await user.tab();
    expect(current()).toMatchObject({ amountFrom: 4990 });
    expect(current().amountTo).toBeUndefined();
    expect(screen.getByText('ab 49,90 €')).toBeInTheDocument();
  });

  it('says why a reading is refused and keeps the last good amount', async () => {
    const { user } = await open();
    await user.type(screen.getByLabelText('Betrag von'), '1.234');
    await user.tab();
    expect(screen.getByText(/Tausender oder Nachkommastellen/u)).toBeInTheDocument();
    expect(current().amountFrom).toBeUndefined();
    await user.clear(screen.getByLabelText('Betrag von'));
    await user.type(screen.getByLabelText('Betrag von'), 'viel');
    await user.tab();
    expect(screen.getByText(/Das ist kein Betrag/u)).toBeInTheDocument();
    await user.clear(screen.getByLabelText('Betrag von'));
    await user.type(screen.getByLabelText('Betrag von'), '-5,00');
    await user.tab();
    expect(screen.getByText('Schreiben Sie den Betrag ohne Vorzeichen.')).toBeInTheDocument();
    expect(screen.getByLabelText('Betrag von')).toBeInvalid();
    expect(current().amountFrom).toBeUndefined();
  });

  it('refuses from above to', async () => {
    const { user } = await open();
    await user.type(screen.getByLabelText('Betrag von'), '50,00');
    await user.type(screen.getByLabelText('Betrag bis'), '40,00');
    await user.tab();
    expect(screen.getByText('Dieser Betrag liegt unter dem Betrag „von“.')).toBeInTheDocument();
    expect(current().amountTo).toBeUndefined();
  });

  it('stays closed for an amount in the URL, counts it on the button and shows it in the fields', async () => {
    const user = userEvent.setup();
    renderIn(<Harness initial={{ period: { kind: 'all' }, amountFrom: 4000 }} />);
    const button = screen.getByRole('button', { name: 'Filter · 1' });
    expect(button).toHaveAttribute('aria-expanded', 'false');
    await user.click(button);
    expect(screen.getByLabelText('Betrag von')).toHaveValue('40,00');
  });

  it('closes with Escape and gives the focus back to the button, and stays open while a field is left', async () => {
    const user = userEvent.setup();
    renderIn(<Harness />);
    const button = screen.getByRole('button', { name: 'Filter' });
    await user.click(button);
    await user.click(screen.getByLabelText('Betrag von'));
    await user.tab();
    expect(button).toHaveAttribute('aria-expanded', 'true');
    await user.click(screen.getByLabelText('Betrag von'));
    await user.keyboard('{Escape}');
    expect(button).toHaveAttribute('aria-expanded', 'false');
    expect(button).toHaveFocus();
    await user.click(button);
    await user.click(screen.getByRole('button', { name: 'Fertig' }));
    expect(button).toHaveAttribute('aria-expanded', 'false');
    await user.click(button);
    await user.click(document.body);
    expect(button).toHaveAttribute('aria-expanded', 'false');
  });

  it('has no button for a list with nothing for the panel', () => {
    renderIn(<Harness options={{ dateLabel: 'Belegdatum' }} />);
    expect(screen.queryByRole('button', { name: /^Filter/u })).not.toBeInTheDocument();
  });
});

describe('the search and the page\'s own filters', () => {
  it('has a search field with a hidden label, a clear button and a chip for each own filter', async () => {
    const user = userEvent.setup();
    const removed = vi.fn();
    const typed = vi.fn();
    renderIn(
      <ListToolbar
        search={{ id: 's', label: 'Suchen', placeholder: 'Nummer', value: 'abc', onChange: typed }}
        extras={[{ key: 'kind', control: <label>Art<input type="checkbox" /></label>, chip: 'Art: Anzahlung', onRemove: removed }]}
      />,
    );
    expect(screen.getByRole('searchbox', { name: 'Suchen' })).toHaveValue('abc');
    await user.click(screen.getByRole('button', { name: 'Suche löschen' }));
    expect(typed).toHaveBeenCalledWith('');
    expect(screen.getByRole('button', { name: 'Filter · 1' })).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Filter entfernen: Art: Anzahlung' }));
    expect(removed).toHaveBeenCalledOnce();
  });
});

describe('the chips', () => {
  const SET: ListFilters = { period: { kind: 'month', year: 2026, month: 3 }, direction: 'out', amountFrom: 100_000 };

  it('shows one chip per set filter, with the date it counts by, and removes one with the keyboard', async () => {
    const user = userEvent.setup();
    renderIn(<Harness initial={{ ...SET, dateField: 'payment' }} secondDates={['payment']} />);
    const chips = screen.getByRole('list', { name: 'Gesetzte Filter' });
    expect(within(chips).getAllByRole('listitem').map((item) => item.textContent)).toEqual(['März 2026 (nach Zahlungsdatum)×', 'Ausgang×', 'ab 1.000,00\u00a0€×']);
    await user.click(screen.getByRole('button', { name: 'Filter entfernen: Ausgang' }));
    expect(current().direction).toBeUndefined();
    expect(current().amountFrom).toBe(100_000);
    // the focus moved on to the first chip left
    expect(screen.getByRole('button', { name: /Filter entfernen: März 2026/u })).toHaveFocus();
  });

  it('removes the period chip back to the list\'s default period', async () => {
    const user = userEvent.setup();
    renderIn(<Harness initial={{ ...SET, period: { kind: 'all' } }} options={{ ...OPTIONS, defaultPeriod: PERIOD_THIS_YEAR }} />);
    expect(screen.getByRole('button', { name: 'Filter entfernen: Alle Zeiträume' })).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Filter entfernen: Alle Zeiträume' }));
    expect(current().period).toEqual(PERIOD_THIS_YEAR);
  });

  it('offers "Alle Filter entfernen" from two filters on', async () => {
    const user = userEvent.setup();
    const one = renderIn(<Harness initial={{ period: { kind: 'all' }, direction: 'in' }} />);
    expect(screen.queryByRole('button', { name: 'Alle Filter entfernen' })).not.toBeInTheDocument();
    one.unmount();
    renderIn(<Harness initial={SET} />);
    await user.click(screen.getByRole('button', { name: 'Alle Filter entfernen' }));
    expect(current()).toEqual({ period: { kind: 'all' } });
  });

  it('names records without a date or an amount, and the unpaid ones under the payment date', () => {
    renderIn(<ListFilterChips value={{ period: { kind: 'all' }, missing: 'amount' }} onChange={vi.fn()} options={OPTIONS} />);
    expect(screen.getByText('Ohne Betrag')).toBeInTheDocument();
    renderIn(<ListFilterChips value={{ period: { kind: 'all' }, missing: 'date', dateField: 'payment' }} onChange={vi.fn()} options={OPTIONS} />);
    expect(screen.getByText('Noch nicht bezahlt')).toBeInTheDocument();
  });

  it('says it in English with the same structure', () => {
    renderIn(<ListFilterChips value={{ period: { kind: 'quarter', year: 2026, quarter: 1 }, amountFrom: 4000, amountTo: 5000 }} onChange={vi.fn()} options={OPTIONS} />, { locale: 'en' });
    expect(screen.getByText('Q1 2026')).toBeInTheDocument();
    expect(screen.getByText('€40.00 to €50.00')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Remove all filters' })).toBeInTheDocument();
  });
});

describe('the notices of a filtered list', () => {
  it('says a filtered list is empty and clears the filters', async () => {
    const user = userEvent.setup();
    const onClear = vi.fn();
    renderIn(<FilteredEmpty onClear={onClear} />);
    expect(screen.getByText('Mit diesen Filtern gibt es keine Einträge.')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Alle Filter entfernen' }));
    expect(onClear).toHaveBeenCalledOnce();
  });

  it('counts what dropped out and shows it on request', async () => {
    const user = userEvent.setup();
    const onShow = vi.fn();
    renderIn(
      <>
        <DroppedNotice count={3} kind="date" onShow={onShow} />
        <DroppedNotice count={1} kind="unpaid" onShow={onShow} />
        <DroppedNotice count={2} kind="amount" onShow={onShow} />
        <DroppedNotice count={0} kind="amount" onShow={onShow} />
      </>,
    );
    expect(screen.getByText(/3 Belege ohne Belegdatum,/u)).toBeInTheDocument();
    expect(screen.getByText(/1 Beleg noch nicht bezahlt erfasst,/u)).toBeInTheDocument();
    expect(screen.getAllByRole('button')).toHaveLength(3);
    await user.click(screen.getByRole('button', { name: '3 Belege ohne Belegdatum anzeigen' }));
    expect(onShow).toHaveBeenCalledOnce();
  });

  it('has a line for amounts in the currency of the document', () => {
    renderIn(<FilterCurrencyNote />);
    expect(screen.getByText('Beträge in der Währung des Belegs.')).toBeInTheDocument();
  });
});
