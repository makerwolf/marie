/** The model of the page "Jahr abschließen" (ADR-0051, slice 2): what `fiscal_year.close_check` returns, ready for the screen. */
import type { CommandInput, CommandOutput } from '../../api/client';

export type CloseCheck = CommandOutput<'fiscal_year.close_check'>;
export type CloseItem = CloseCheck['items'][number];
export type CloseKey = CloseItem['key'];
export type ShouldKey = NonNullable<CommandInput<'fiscal_year.close'>['accepted']>[number];

/** The items a person may accept (weight `should`) and that are open. */
export function openShould(check: CloseCheck): (CloseItem & { key: ShouldKey })[] {
  return check.items.filter((item): item is CloseItem & { key: ShouldKey } => item.weight === 'should' && item.open);
}

export const hasOpenBlocker = (check: CloseCheck): boolean => check.items.some((item) => item.weight === 'blocks' && item.open);

/** What the button still waits for: a blocker, an open point that is not accepted, or nothing. */
export function waitingFor(check: CloseCheck, accepted: ReadonlySet<string>): 'blocks' | 'accept' | null {
  if (hasOpenBlocker(check)) return 'blocks';
  return openShould(check).some((item) => !accepted.has(item.key)) ? 'accept' : null;
}

/** The earliest earlier year that is still open, when the check names one. */
export function earlierYearOf(check: CloseCheck | undefined): number | null {
  const item = check?.items.find((entry) => entry.key === 'earlier_year_open' && entry.open);
  const year = Number(item?.detail);
  return Number.isInteger(year) ? year : null;
}

/** The year the page opens on when the address names none: the previous calendar year (a caller moves on to an earlier open one). */
export const defaultCloseYear = (now: Date): number => now.getFullYear() - 1;

/** "2026-11" as "11/2026", "2026-Q4" as "Q4/2026"; the list of the server is comma separated. */
export function periodsText(detail: string | undefined): string {
  return (detail ?? '')
    .split(',')
    .map((part) => part.trim())
    .filter((part) => part !== '')
    .map((part) => {
      const quarter = /^(\d{4})-Q(\d)$/u.exec(part);
      if (quarter !== null) return `Q${quarter[2]}/${quarter[1]}`;
      const month = /^(\d{4})-(\d{2})$/u.exec(part);
      return month === null ? part : `${month[2]}/${month[1]}`;
    })
    .join(', ');
}
