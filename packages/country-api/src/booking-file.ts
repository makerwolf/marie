/**
 * Booking files for the programs tax advisors use (ADR-0080): the entries of a period in the import format of one program, with the advisor's own account
 * numbers. A country module knows the programs of its country and their tax keys; who assigned which number, and which entries are asked for, is not its matter.
 */

export interface BookingFileLine {
  /** The number in the advisor's chart; null: not assigned yet. */
  readonly accountNumber: number | null;
  /** `vat`: one of the two accounts of the tax. `money`: a bank account or the cash. */
  readonly role: 'vat' | 'money' | 'other';
  /** Which side the tax of the line is on: `output` for income, else `input`. */
  readonly side: 'input' | 'output';
  /** Signed minor units, debit positive. */
  readonly amount: number;
  /** The tax fields of the line, signed as on the document; null without a tax code. */
  readonly tax: { readonly codeKey: string; readonly base: number; readonly amount: number } | null;
}

export interface BookingFileEntry {
  /** The number of the entry in the journal. */
  readonly number: number;
  readonly date: string;
  readonly text: string;
  /** The number of the receipt or invoice, if there is exactly one. */
  readonly reference: string | null;
  /** On which kind of account the money moved. */
  readonly money: 'bank' | 'cash' | null;
  readonly opening: boolean;
  /** The VAT ID of the customer. */
  readonly partnerVatId: string | null;
  /** The document that goes with the entry: its file name inside `documentFolder`. */
  readonly documentName: string | null;
  readonly lines: readonly BookingFileLine[];
}

export type BookingFileSkipReason =
  | 'opening_entry'
  | 'owed_tax_before_payment'
  | 'tax_code_not_supported'
  | 'tax_does_not_add_up'
  | 'vat_id_missing'
  | 'same_account'
  | 'no_counter_line';

export interface BookingFileResult {
  readonly content: Uint8Array;
  /** The numbers of the entries that are in the file. */
  readonly written: readonly number[];
  readonly lineCount: number;
  /** Entries the format cannot take safely: they are not in the file and have to be booked by hand. */
  readonly skipped: readonly { readonly number: number; readonly reason: BookingFileSkipReason }[];
  /** Lines that need an account number and have none; as long as there are any, the file is not complete. `line` is the index in the entry. */
  readonly unassigned: readonly { readonly number: number; readonly line: number }[];
}

export interface BookingFileProgram {
  /** Stable key, for example `rzl`. */
  readonly key: string;
  readonly name: string;
  readonly fileName: string;
  readonly documentFolder: string;
  readonly accountNumbers: { readonly min: number; readonly max: number };
  build(entries: readonly BookingFileEntry[]): BookingFileResult;
}
