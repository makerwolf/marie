import { screen, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { mockApi, ok, signedInRoutes } from '../../test/mockApi';
import { renderApp } from '../../test/render';
import { bytesOfBase64, intervalKey } from './seriesModel';

afterEach(() => vi.unstubAllGlobals());

const SERIES = {
  id: 's-1',
  name: 'Hosting',
  supplierName: 'Server GmbH',
  description: null,
  intervalMonths: 4,
  startDate: '2025-01-01',
  endDate: null,
  origin: 'import',
  createdAt: '2026-12-01T10:00:00.000Z',
  receiptCount: 2,
};

describe('the interval in words', () => {
  it('names the usual intervals and counts the others in months', () => {
    expect(intervalKey(1)).toBe('monthly');
    expect(intervalKey(3)).toBe('quarterly');
    expect(intervalKey(6)).toBe('half_yearly');
    expect(intervalKey(12)).toBe('yearly');
    expect(intervalKey(4)).toBe('every');
    expect(intervalKey(24)).toBe('every');
  });

  it('reads the bytes of a base64 text', () => {
    expect(Array.from(new Uint8Array(bytesOfBase64('AQID')))).toEqual([1, 2, 3]);
  });
});

describe('the series pages', () => {
  it('shows the head and the receipts newest first', async () => {
    mockApi(
      signedInRoutes({
        'POST /api/commands/receipt_series.get': () =>
          ok({
            ...SERIES,
            file: null,
            receipts: [
              { id: 'r-1', issueDate: '2026-01-01', grossTotal: 1000, currency: 'EUR', status: 'imported' },
              { id: 'r-2', issueDate: '2026-05-01', grossTotal: 1200, currency: 'EUR', status: 'booked' },
            ],
          }),
      }),
    );
    renderApp('/receipts/series/s-1');
    expect(await screen.findByRole('heading', { level: 1, name: 'Hosting' })).toBeInTheDocument();
    expect(screen.getByTestId('series-interval')).toHaveTextContent('alle 4 Monate');
    expect(screen.getByTestId('series-end')).toHaveTextContent('läuft');
    expect(screen.getByTestId('series-count')).toHaveTextContent('2 Belege');
    expect(screen.getByTestId('series-no-file')).toBeInTheDocument();
    const rows = within(screen.getByTestId('series-receipts')).getAllByTestId('series-receipt');
    expect(rows[0]).toHaveTextContent('Gebucht');
    expect(rows[1]).toHaveTextContent('Übernommen');
  });

  it('lists the series with their interval and number of receipts', async () => {
    mockApi(
      signedInRoutes({
        'POST /api/commands/receipt_series.list': () => ok({ series: [{ ...SERIES, intervalMonths: 12 }], nextAfterId: null }),
      }),
    );
    renderApp('/receipts/series');
    const row = await screen.findByTestId('series-row');
    expect(row).toHaveTextContent('Hosting');
    expect(row).toHaveTextContent('jährlich');
    expect(row).toHaveTextContent('läuft');
  });
});
