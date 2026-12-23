import { screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useState } from 'react';
import { describe, expect, it, vi } from 'vitest';
import { renderIn } from '../test/render';
import { DateField } from './DateField';

function Harness({ initial = '15.03.2026', onPick, readOnly = false, min, max }: { initial?: string; onPick?: (iso: string) => void; readOnly?: boolean; min?: string; max?: string }) {
  const [text, setText] = useState(initial);
  return (
    <>
      <DateField label="Belegdatum" text={text} onTextChange={setText} readOnly={readOnly} {...(onPick !== undefined && { onPick })} {...(min !== undefined && { min })} {...(max !== undefined && { max })} />
      <button type="button">Danach</button>
    </>
  );
}
const opener = () => screen.getByRole('button', { name: 'Kalender öffnen: Belegdatum' });

describe('the calendar of a date field', () => {
  it('opens on the month of the date, takes a day and gives the focus back', async () => {
    const user = userEvent.setup();
    const onPick = vi.fn();
    renderIn(<Harness onPick={onPick} />);
    await user.click(opener());
    const dialog = screen.getByRole('dialog', { name: 'Kalender' });
    expect(within(dialog).getByRole('grid', { name: 'März 2026' })).toBeInTheDocument();
    // The week begins on Monday.
    expect(within(dialog).getAllByRole('columnheader')[0]).toHaveTextContent('Mo');
    expect(within(dialog).getByRole('gridcell', { selected: true })).toHaveTextContent('15');
    expect(within(dialog).getByRole('button', { name: 'Sonntag, 15. März 2026' })).toHaveFocus();
    await user.click(within(dialog).getByRole('button', { name: 'Freitag, 20. März 2026' }));
    expect(screen.getByLabelText('Belegdatum')).toHaveValue('20.03.2026');
    expect(onPick).toHaveBeenCalledExactlyOnceWith('2026-03-20');
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(opener()).toHaveFocus();
  });

  it('is usable with the keyboard alone', async () => {
    const user = userEvent.setup();
    renderIn(<Harness />);
    opener().focus();
    await user.keyboard('{Enter}');
    await user.keyboard('{ArrowRight}{ArrowDown}');
    expect(screen.getByRole('button', { name: 'Montag, 23. März 2026' })).toHaveFocus();
    await user.keyboard('{End}{PageDown}');
    expect(screen.getByRole('button', { name: 'Mittwoch, 29. April 2026' })).toHaveFocus();
    await user.keyboard('{Shift>}{PageUp}{/Shift}{Enter}');
    expect(screen.getByLabelText('Belegdatum')).toHaveValue('29.04.2025');
  });

  it('moves by month and year with its buttons', async () => {
    const user = userEvent.setup();
    renderIn(<Harness />);
    await user.click(opener());
    await user.click(screen.getByRole('button', { name: 'Voriger Monat' }));
    await user.click(screen.getByRole('button', { name: 'Voriges Jahr' }));
    expect(screen.getByRole('grid', { name: 'Februar 2025' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Voriges Jahr' })).toHaveFocus();
  });

  it('stays open in Safari, where a press on a button gives the focus to the page around it', async () => {
    const user = userEvent.setup();
    // Safari does not focus a button that is clicked, but the nearest element around it that can take the focus: the `main` of the app.
    const asSafari = (event: MouseEvent): void => {
      if (event.defaultPrevented || !(event.target instanceof Element) || event.target.closest('button') === null) return;
      event.preventDefault();
      event.target.closest<HTMLElement>('[tabindex]:not(button)')?.focus();
    };
    window.addEventListener('mousedown', asSafari);
    try {
      renderIn(
        <main tabIndex={-1}>
          <Harness />
        </main>,
      );
      await user.click(opener());
      for (const [name, month] of [['Nächster Monat', 'April 2026'], ['Nächstes Jahr', 'April 2027'], ['Voriger Monat', 'März 2027'], ['Voriges Jahr', 'März 2026']] as const) {
        await user.click(screen.getByRole('button', { name }));
        expect(screen.getByRole('grid', { name: month })).toBeInTheDocument();
        expect(screen.getByRole('button', { name })).toHaveFocus();
      }
      // A press on the name of the month, in any browser.
      await user.click(screen.getByText('März 2026'));
      await user.click(screen.getByRole('button', { name: 'Freitag, 20. März 2026' }));
      expect(screen.getByLabelText('Belegdatum')).toHaveValue('20.03.2026');
    } finally {
      window.removeEventListener('mousedown', asSafari);
    }
  });

  it('closes with Escape and a click elsewhere, and changes nothing', async () => {
    const user = userEvent.setup();
    renderIn(<Harness />);
    await user.click(opener());
    await user.keyboard('{Escape}');
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(opener()).toHaveFocus();
    await user.click(opener());
    await user.click(screen.getByRole('button', { name: 'Danach' }));
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(screen.getByLabelText('Belegdatum')).toHaveValue('15.03.2026');
  });

  it('offers only the days the field takes', async () => {
    const user = userEvent.setup();
    renderIn(<Harness initial="" min="2020-03-10" max="2020-03-20" />);
    await user.click(opener());
    // Today lies after the range: the calendar opens on its last day, and "Heute" is no choice.
    expect(screen.getByRole('button', { name: 'Freitag, 20. März 2020' })).toHaveFocus();
    expect(screen.getByRole('button', { name: 'Heute' })).toBeDisabled();
    const outside = screen.getByRole('button', { name: 'Samstag, 21. März 2020' });
    expect(outside).toHaveAttribute('aria-disabled', 'true');
    await user.click(outside);
    expect(screen.getByRole('dialog', { name: 'Kalender' })).toBeInTheDocument();
    expect(screen.getByLabelText('Belegdatum')).toHaveValue('');
    await user.click(screen.getByRole('button', { name: 'Dienstag, 10. März 2020' }));
    expect(screen.getByLabelText('Belegdatum')).toHaveValue('10.03.2020');
  });

  it('leaves Ctrl+Enter to the page (book, next step) and does not open for it', async () => {
    const user = userEvent.setup();
    const onKey = vi.fn();
    const listen = (event: globalThis.KeyboardEvent): void => {
      if (event.key === 'Enter') onKey(event.ctrlKey);
    };
    document.addEventListener('keydown', listen);
    renderIn(<Harness />);
    opener().focus();
    await user.keyboard('{Control>}{Enter}{/Control}');
    document.removeEventListener('keydown', listen);
    expect(onKey).toHaveBeenCalledExactlyOnceWith(true);
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });

  it('opens on today for an empty field, and has no button on a frozen one', async () => {
    const user = userEvent.setup();
    const { unmount } = renderIn(<Harness initial="" />);
    await user.click(opener());
    expect(document.activeElement).toHaveAttribute('aria-current', 'date');
    unmount();
    renderIn(<Harness readOnly />);
    expect(screen.queryByRole('button', { name: /Kalender/u })).not.toBeInTheDocument();
  });
});
