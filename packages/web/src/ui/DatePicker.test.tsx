import { screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useState } from 'react';
import { describe, expect, it, vi } from 'vitest';
import { renderIn } from '../test/render';
import { DateField } from './DateField';

function Harness({ initial = '15.03.2026', onPick, readOnly = false }: { initial?: string; onPick?: (iso: string) => void; readOnly?: boolean }) {
  const [text, setText] = useState(initial);
  return (
    <>
      <DateField label="Belegdatum" text={text} onTextChange={setText} picker readOnly={readOnly} {...(onPick !== undefined && { onPick })} />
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
