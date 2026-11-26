import { screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useState } from 'react';
import { describe, expect, it } from 'vitest';
import { renderIn } from '../test/render';
import { DateField } from './DateField';

function Harness({ min, max }: { min?: string; max?: string }) {
  const [text, setText] = useState('');
  return <DateField label="Belegdatum" text={text} onTextChange={setText} {...(min !== undefined && { min })} {...(max !== undefined && { max })} />;
}

describe('the date field', () => {
  it('reads what is typed the Austrian way and says what it understood (de-AT)', async () => {
    const user = userEvent.setup();
    renderIn(<Harness />);
    const field = screen.getByLabelText('Belegdatum');
    await user.type(field, '15.3.2026');
    expect(screen.getByText('Gelesen als Sonntag, 15. März 2026')).toBeInTheDocument();
    await user.clear(field);
    await user.type(field, '150326');
    expect(screen.getByText('Gelesen als Sonntag, 15. März 2026')).toBeInTheDocument();
  });

  it('says it in English with the same input (en)', async () => {
    const user = userEvent.setup();
    renderIn(<Harness />, { locale: 'en' });
    await user.type(screen.getByLabelText('Belegdatum'), '15.03.26');
    expect(screen.getByText(/Read as Sunday,? 15 March 2026/u)).toBeInTheDocument();
    expect(screen.getByPlaceholderText('DD.MM.YYYY')).toBeInTheDocument();
  });

  it('writes a readable date out in full when the field is left', async () => {
    const user = userEvent.setup();
    renderIn(<Harness />);
    const field = screen.getByLabelText('Belegdatum');
    await user.type(field, '1.2.26');
    await user.tab();
    expect(field).toHaveValue('01.02.2026');
  });

  it('a date that cannot be read, or does not exist, is named', async () => {
    const user = userEvent.setup();
    renderIn(<Harness />);
    const field = screen.getByLabelText('Belegdatum');
    await user.type(field, 'gestern');
    expect(screen.getByText(/Das ist kein Datum/u)).toBeInTheDocument();
    expect(field).toHaveAttribute('aria-invalid', 'true');
    await user.clear(field);
    await user.type(field, '31.4.2026');
    expect(screen.getByText('Diesen Tag gibt es nicht.')).toBeInTheDocument();
  });

  it('a range is checked, and named', async () => {
    const user = userEvent.setup();
    renderIn(<Harness min="2026-01-01" max="2026-12-31" />);
    await user.type(screen.getByLabelText('Belegdatum'), '1.1.2025');
    expect(screen.getByText('Das Datum muss zwischen 01.01.2026 und 31.12.2026 liegen.')).toBeInTheDocument();
  });

  it('nothing typed is no error (the form decides whether a date is required)', () => {
    renderIn(<Harness />);
    expect(screen.getByLabelText('Belegdatum')).not.toHaveAttribute('aria-invalid');
  });
});
