import { screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { renderIn } from '../../test/render';
import { ScanToPayChoice } from './ScanToPayChoice';

const base = { choice: null, setting: false, hasIban: true, currency: 'EUR', disabled: false, onChange: () => {} };

describe('the switch for "Zahlen mit Code" on an invoice', () => {
  it('shows the value of the organization setting while the draft follows it', () => {
    renderIn(<ScanToPayChoice {...base} setting />);
    expect(screen.getByRole('checkbox', { name: 'Zahlen mit Code' })).toBeChecked();
    expect(screen.getByText(/Folgt der Einstellung in den Firmendaten: eingeschaltet/u)).toBeInTheDocument();
  });

  it('sets the draft\'s own choice, and goes back to following when the choice equals the setting', async () => {
    const onChange = vi.fn();
    renderIn(<ScanToPayChoice {...base} onChange={onChange} />);
    await userEvent.click(screen.getByRole('checkbox'));
    expect(onChange).toHaveBeenLastCalledWith(true);
    onChange.mockClear();
    renderIn(<ScanToPayChoice {...base} choice={false} setting onChange={onChange} />);
    await userEvent.click(screen.getAllByRole('checkbox')[1] as HTMLElement);
    expect(onChange).toHaveBeenLastCalledWith(null);
  });

  it('is off and disabled with a hint for another currency, and warns when there is no IBAN', () => {
    renderIn(<ScanToPayChoice {...base} setting currency="USD" />);
    expect(screen.getByRole('checkbox')).toBeDisabled();
    expect(screen.getByRole('checkbox')).not.toBeChecked();
    expect(screen.getByText('Zahlen mit Code gibt es nur für Rechnungen in Euro.')).toBeInTheDocument();
    renderIn(<ScanToPayChoice {...base} choice hasIban={false} />);
    expect(screen.getByText(/ohne Code ausgestellt/u)).toBeInTheDocument();
  });
});
