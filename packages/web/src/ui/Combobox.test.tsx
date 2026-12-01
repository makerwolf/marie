import { act, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useState } from 'react';
import { describe, expect, it } from 'vitest';
import { renderIn } from '../test/render';
import { Combobox, type ComboOption } from './Combobox';

const CUSTOMERS: readonly ComboOption[] = [
  { value: 'c-1', label: 'Muster GmbH' },
  { value: 'c-2', label: 'Huber Einzelunternehmen' },
];

/** Hands the options over later, the way a slow server would. */
let deliver: () => void = () => undefined;

function Harness({ initial, loading: startsLoading }: { initial: readonly ComboOption[]; loading: boolean }) {
  const [value, setValue] = useState<string | null>(null);
  const [options, setOptions] = useState(initial);
  const [loading, setLoading] = useState(startsLoading);
  deliver = () => {
    setOptions(CUSTOMERS);
    setLoading(false);
  };
  return (
    <>
      <Combobox label="Kunde" options={options} value={value} onChange={setValue} loading={loading} />
      <output data-testid="chosen">{value ?? 'none'}</output>
    </>
  );
}

describe('the combobox', () => {
  it('keeps what a fast typist entered while the options load, and chooses once they are there', async () => {
    const user = userEvent.setup();
    renderIn(<Harness initial={[]} loading />);
    const field = screen.getByRole('combobox', { name: 'Kunde' });
    await user.type(field, 'Huber{ArrowDown}{Enter}');
    // Nothing is chosen, nothing is dropped: the text and the list stay, and the list says why it is empty.
    expect(screen.getByTestId('chosen')).toHaveTextContent('none');
    expect(field).toHaveValue('Huber');
    expect(screen.getByRole('listbox')).toHaveTextContent('Wird geladen …');

    act(() => deliver());
    expect(screen.getByRole('option', { name: 'Huber Einzelunternehmen' })).toHaveAttribute('data-active', 'true');
    await user.keyboard('{Enter}');
    expect(screen.getByTestId('chosen')).toHaveTextContent('c-2');
    expect(field).toHaveValue('Huber Einzelunternehmen');
  });

  it('keeps the highlight inside the results when they shrink', async () => {
    const user = userEvent.setup();
    renderIn(<Harness initial={CUSTOMERS} loading={false} />);
    const field = screen.getByRole('combobox', { name: 'Kunde' });
    await user.click(field);
    await user.keyboard('{ArrowDown}');
    await user.type(field, 'mus');
    await user.keyboard('{Enter}');
    expect(screen.getByTestId('chosen')).toHaveTextContent('c-1');
  });

  it('says "Nichts gefunden." and keeps the text when nothing matches', async () => {
    const user = userEvent.setup();
    renderIn(<Harness initial={CUSTOMERS} loading={false} />);
    const field = screen.getByRole('combobox', { name: 'Kunde' });
    await user.type(field, 'xyz{Enter}');
    expect(screen.getByTestId('chosen')).toHaveTextContent('none');
    expect(field).toHaveValue('xyz');
    expect(screen.getByRole('listbox')).toHaveTextContent('Nichts gefunden.');
  });
});
