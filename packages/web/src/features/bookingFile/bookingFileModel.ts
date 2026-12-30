/** The booking file for the tax advisor's program (ADR-0080): periods, the address of the download and what is still open. */
import type { CommandOutput } from '../../api/client';
import type { ComboOption } from '../../ui/Combobox';
import type { Period } from '../handover/handoverModel';

export type BookingFileState = CommandOutput<'booking_file.get'>;
export type AssignableAccount = BookingFileState['accounts'][number];

const pad = (value: number): string => String(value).padStart(2, '0');

/** A calendar month `YYYY-MM` as a period. */
export function monthPeriod(month: string): Period {
  const [year, number] = month.split('-').map(Number) as [number, number];
  return { from: `${month}-01`, to: `${month}-${pad(new Date(Date.UTC(year, number, 0)).getUTCDate())}` };
}

/** The months the select offers, newest first: this one and the twelve before. */
export function monthChoices(today: string): string[] {
  const first = Number(today.slice(0, 4)) * 12 + Number(today.slice(5, 7)) - 1;
  return Array.from({ length: 13 }, (_, back) => first - back).map((index) => `${Math.floor(index / 12)}-${pad((index % 12) + 1)}`);
}

export function downloadHref(period: Period, options: { readonly onlyNew: boolean; readonly withAssets: boolean }): string {
  return `/api/booking-file?from=${period.from}&to=${period.to}&onlyNew=${options.onlyNew}&withAssets=${options.withAssets}`;
}

export const numberOptions = (chart: BookingFileState['chartAccounts']): ComboOption[] => chart.map(({ number, name }) => ({ value: String(number), label: `${number} ${name}` }));

/** An account needs a number of its own, or one for every tax code it was used with. An account of the tax needs one only in some cases: the preview says so. */
export function isOpen(account: AssignableAccount): boolean {
  if (account.vat || account.number !== null) return false;
  const covered = account.taxCodes.filter((code) => code.number !== null).reduce((total, code) => total + code.lines, 0);
  return covered < account.lines;
}

export const SKIP_CODES = ['opening_entry', 'owed_tax_before_payment', 'tax_code_not_supported', 'tax_does_not_add_up', 'vat_id_missing', 'same_account', 'no_counter_line'] as const;
export const NOTE_CODES = ['tax_month_differs', 'more_documents', 'no_document'] as const;
export type RemarkCode = (typeof SKIP_CODES)[number] | (typeof NOTE_CODES)[number];
export const isRemarkCode = (code: string): code is RemarkCode => (SKIP_CODES as readonly string[]).includes(code) || (NOTE_CODES as readonly string[]).includes(code);
