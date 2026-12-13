/**
 * Which second date a list offers for a period (ADR-0053, section 3): the one that decides the VAT period under the tax profile
 * in force. Cash-basis VAT counts a payment in the period it was made (`payment`), accrual-basis VAT the supply (`supply`). A
 * profile that changes inside the period gives both; for everything, every basis any profile has.
 */
import { useMemo } from 'react';
import type { CommandOutput } from '../../api/client';
import { useCommandQuery } from '../../api/hooks';
import type { SecondDate } from './listFilters';
import type { DayRange } from './period';

type ProfilePeriod = Pick<CommandOutput<'tax_profile.list'>['periods'][number], 'validFrom' | 'validTo' | 'vatBasis'>;

/** `validTo` is exclusive (the day the next profile starts), the range's ends are inclusive; an open end reaches on without limit. */
export function secondDatesFor(range: DayRange, profiles: readonly ProfilePeriod[]): SecondDate[] {
  const found = new Set<SecondDate>();
  for (const profile of profiles) {
    const startsBeforeEnd = range.to === undefined || profile.validFrom <= range.to;
    const endsAfterStart = profile.validTo === null || range.from === undefined || profile.validTo > range.from;
    if (startsBeforeEnd && endsAfterStart) found.add(profile.vatBasis === 'cash' ? 'payment' : 'supply');
  }
  return (['payment', 'supply'] as const).filter((date) => found.has(date));
}

/**
 * The second dates the bar offers for the chosen days: read from the tax profiles. `undefined` while they load (the bar keeps
 * what the URL says meanwhile); an empty list when there is no profile or it cannot be read.
 */
export function useVatDateChoices(range: DayRange): readonly SecondDate[] | undefined {
  const profiles = useCommandQuery('tax_profile.list', {}, { staleTime: 5 * 60_000 });
  const { from, to } = range;
  const periods = profiles.data?.periods;
  return useMemo(() => {
    if (profiles.isError) return [];
    return periods === undefined ? undefined : secondDatesFor({ ...(from !== undefined && { from }), ...(to !== undefined && { to }) }, periods);
  }, [profiles.isError, periods, from, to]);
}
