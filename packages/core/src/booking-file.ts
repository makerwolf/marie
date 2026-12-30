/**
 * What booking files for a tax advisor's program need from persistence (ADR-0080): the chart of accounts the advisor's office uploaded, which of its numbers
 * stands for which account of the organization, and which downloads were made. The figures come from the handover reader.
 */
import { storeKey } from './unit-of-work.js';

export interface AdvisorChartAccount {
  readonly number: number;
  readonly name: string;
}

export interface AdvisorChart {
  /** The key of the program, for example the one of the country module. */
  readonly program: string;
  /** The name of the uploaded file; null for pasted text. */
  readonly fileName: string | null;
  readonly uploadedAt: string;
  readonly uploadedBy: string | null;
  readonly accountCount: number;
}

export interface AccountAssignment {
  readonly accountId: string;
  /** Only for lines with this tax code; null: for the account in general. */
  readonly taxCode: string | null;
  readonly number: number;
}

/** A pair of account and tax code that posted entries have. */
export interface AccountUse {
  readonly accountId: string;
  readonly taxCode: string | null;
  readonly lines: number;
}

export interface BookingFileRun {
  readonly from: string;
  readonly to: string;
  readonly withAssets: boolean;
  /** The highest entry number of the journal when the file was made: an entry of the period with a higher one came later. */
  readonly lastEntryNumber: number;
  readonly createdAt: string;
  readonly createdBy: string | null;
}

export interface BookingFileStore {
  chart(): Promise<AdvisorChart | undefined>;
  /** By number. */
  chartAccounts(): Promise<readonly AdvisorChartAccount[]>;
  /** Replaces the chart; assignments stay. */
  replaceChart(chart: { readonly program: string; readonly fileName: string | null; readonly accounts: readonly AdvisorChartAccount[] }): Promise<void>;
  assignments(): Promise<readonly AccountAssignment[]>;
  /** `number` null takes the assignment away. */
  assign(accountId: string, taxCode: string | null, number: number | null): Promise<void>;
  uses(): Promise<readonly AccountUse[]>;
  lastEntryNumber(): Promise<number>;
  /** Newest first. */
  runs(): Promise<readonly BookingFileRun[]>;
  recordRun(run: Pick<BookingFileRun, 'from' | 'to' | 'withAssets' | 'lastEntryNumber'>): Promise<void>;
}

export const BOOKING_FILE_STORE = storeKey<BookingFileStore>('booking-file');
