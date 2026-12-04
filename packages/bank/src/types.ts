export type StatementFormat = 'camt.053.001.02' | 'camt.053.001.08' | 'csv' | 'sevdesk' | 'fetched';

export interface ParsedEntryDetail {
  /** Signed minor units; null when the bank gives no amount per detail. */
  amount: number | null;
  counterpartyName: string | null;
  counterpartyIban: string | null;
  remittance: string | null;
  endToEndId: string | null;
}

export interface ParsedEntry {
  /** ISO date */
  bookingDate: string;
  valueDate: string | null;
  /** Signed minor units; credit positive, debit negative. */
  amount: number;
  currency: string;
  counterpartyName: string | null;
  /** Upper case, no spaces. */
  counterpartyIban: string | null;
  /** Unstructured and structured reference joined, whitespace collapsed. */
  remittance: string | null;
  /** 'NOTPROVIDED' becomes null. */
  endToEndId: string | null;
  /** AcctSvcrRef of the entry. */
  bankReference: string | null;
  /** One per TxDtls when the entry is a batch (more than one), else empty. */
  details: ParsedEntryDetail[];
}

export interface ParsedStatement {
  format: StatementFormat;
  accountIban: string | null;
  currency: string | null;
  from: string | null;
  to: string | null;
  /** Signed minor units. */
  openingBalance: number | null;
  closingBalance: number | null;
  entries: ParsedEntry[];
  skippedPending: number;
  /** Rows of the file that could not be read, by reason (the `sevdesk` format); absent for the others. */
  unreadable?: Readonly<Record<string, number>>;
}

export interface CsvMapping {
  separator: ';' | ',' | '\t';
  encoding: 'utf-8' | 'windows-1252';
  /** Rows before the first data row (header and preamble). */
  headerRows: number;
  dateFormat: 'DD.MM.YYYY' | 'YYYY-MM-DD' | 'DD/MM/YYYY';
  decimal: ',' | '.';
  /** Zero-based column indexes. */
  columns: {
    bookingDate: number;
    valueDate?: number;
    amount?: number;
    debit?: number;
    credit?: number;
    currency?: number;
    counterpartyName?: number;
    counterpartyIban?: number;
    remittance?: number[];
    bankReference?: number;
  };
}
