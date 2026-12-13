import { QueryClientProvider } from '@tanstack/react-query';
import { renderHook, waitFor } from '@testing-library/react';
import type { ReactNode } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createAppQueryClient } from '../../app/App';
import { mockApi, ok } from '../../test/mockApi';
import { secondDatesFor } from './vatDateChoices';
import { useVatDateChoices } from './vatDateChoices';
import type { DayRange } from './period';

afterEach(() => vi.unstubAllGlobals());

const profile = (validFrom: string, validTo: string | null, vatBasis: 'cash' | 'accrual') => ({
  id: `p-${validFrom}`, validFrom, validTo, vatScheme: 'AT:standard', vatBasis, vatFilingFrequency: 'monthly', profitMethod: 'cash_basis', profitVatTreatment: 'gross', flatRateScheme: null,
});

function choices(range: DayRange, periods: unknown[]) {
  mockApi({ 'POST /api/commands/tax_profile.list': () => ok({ periods }) });
  const client = createAppQueryClient();
  const wrapper = ({ children }: { children: ReactNode }) => <QueryClientProvider client={client}>{children}</QueryClientProvider>;
  return renderHook(() => useVatDateChoices(range), { wrapper });
}

describe('the second dates a period offers', () => {
  it('offers the payment date under cash-basis VAT', async () => {
    const { result } = choices({ from: '2026-03-01', to: '2026-03-31' }, [profile('2025-01-01', null, 'cash')]);
    expect(result.current).toBeUndefined();
    await waitFor(() => expect(result.current).toEqual(['payment']));
  });

  it('offers the supply date under accrual-basis VAT', async () => {
    const { result } = choices({ from: '2026-03-01', to: '2026-03-31' }, [profile('2025-01-01', null, 'accrual')]);
    await waitFor(() => expect(result.current).toEqual(['supply']));
  });

  it('offers both when the profile changes inside the period', async () => {
    const periods = [profile('2025-01-01', '2026-03-16', 'cash'), profile('2026-03-16', null, 'accrual')];
    const inside = choices({ from: '2026-03-01', to: '2026-03-31' }, periods);
    await waitFor(() => expect(inside.result.current).toEqual(['payment', 'supply']));
  });

  it('follows the profile in force: the change on the first day of the period leaves the old one out', async () => {
    const periods = [profile('2025-01-01', '2026-03-01', 'cash'), profile('2026-03-01', null, 'accrual')];
    const { result } = choices({ from: '2026-03-01', to: '2026-03-31' }, periods);
    await waitFor(() => expect(result.current).toEqual(['supply']));
  });

  it('offers every basis any profile has for all days', async () => {
    const periods = [profile('2024-01-01', '2026-03-16', 'cash'), profile('2026-03-16', null, 'accrual')];
    const { result } = choices({}, periods);
    await waitFor(() => expect(result.current).toEqual(['payment', 'supply']));
  });

  it('offers none without a profile', async () => {
    const { result } = choices({ from: '2026-03-01', to: '2026-03-31' }, []);
    await waitFor(() => expect(result.current).toEqual([]));
  });

  it('is empty when the profiles cannot be read', async () => {
    mockApi({ 'POST /api/commands/tax_profile.list': () => ({ status: 500, body: { error: { reason: 'internal', message: 'No.' } } }) });
    const client = createAppQueryClient();
    client.setDefaultOptions({ queries: { retry: false } });
    const wrapper = ({ children }: { children: ReactNode }) => <QueryClientProvider client={client}>{children}</QueryClientProvider>;
    const { result } = renderHook(() => useVatDateChoices({}), { wrapper });
    await waitFor(() => expect(result.current).toEqual([]));
  });
});

describe('secondDatesFor', () => {
  it('reads the open ends of a period as without limit', () => {
    const periods = [profile('2024-01-01', '2025-01-01', 'cash'), profile('2025-01-01', null, 'accrual')];
    expect(secondDatesFor({ from: '2025-06-01' }, periods)).toEqual(['supply']);
    expect(secondDatesFor({ to: '2024-06-01' }, periods)).toEqual(['payment']);
    expect(secondDatesFor({ from: '2023-01-01', to: '2023-12-31' }, periods)).toEqual([]);
  });
});
