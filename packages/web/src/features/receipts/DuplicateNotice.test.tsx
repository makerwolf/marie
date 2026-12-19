import { screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { renderIn } from '../../test/render';
import { DuplicateNotice } from './DuplicateNotice';

const other = { receiptId: '00000000-0000-7000-8000-0000000000a1', reason: 'same_number', status: 'booked', supplierName: 'Zwirbel GmbH', documentNumber: 'RE-1', issueDate: '2026-03-15', grossTotal: 12_000, currency: 'EUR' } as const;

describe('DuplicateNotice', () => {
  it('lists the other receipt as a link with its values, status and reason, and says what to do', async () => {
    renderIn(<DuplicateNotice receipt={{ duplicates: [other] }} />, { router: true });
    expect(await screen.findByText('Diesen Beleg gibt es vielleicht schon')).toBeInTheDocument();
    const link = screen.getByRole('link', { name: /Zwirbel GmbH · RE-1 · .*120,00/u });
    expect(link).toHaveAttribute('href', `/receipts/${other.receiptId}`);
    expect(screen.getByTestId('duplicate')).toHaveTextContent('Gebucht');
    expect(screen.getByTestId('duplicate')).toHaveTextContent('Gleicher Lieferant und gleiche Belegnummer');
    expect(screen.getByText(/„Ablehnen“/u)).toBeInTheDocument();
  });

  it('names the reason of equal values', async () => {
    renderIn(<DuplicateNotice receipt={{ duplicates: [{ ...other, reason: 'same_values', documentNumber: null, status: 'inbox' }] }} />, { router: true });
    expect(await screen.findByTestId('duplicate')).toHaveTextContent('Gleiches Datum und gleicher Betrag');
  });

  it('shows nothing without duplicates', async () => {
    renderIn(<DuplicateNotice receipt={{ duplicates: [] }} />, { router: true });
    expect(screen.queryByTestId('duplicates')).not.toBeInTheDocument();
  });
});
