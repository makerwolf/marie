import { DomainError } from '@marie/core';

export type BankParseErrorCode =
  | 'file_empty'
  | 'file_too_large'
  | 'not_xml'
  | 'dtd_not_allowed'
  | 'wrong_message_type'
  | 'missing_element'
  | 'bad_date'
  | 'bad_amount'
  | 'unsupported_currency'
  | 'bad_encoding'
  | 'csv_bad_mapping'
  | 'csv_column_count'
  | 'csv_no_rows'
  | 'bad_option'
  | 'not_json'
  | 'wrong_file_shape';

/** A bank file was refused. The message says what to fix and never contains file contents beyond a short value. */
export class BankParseError extends DomainError<BankParseErrorCode> {
  constructor(code: BankParseErrorCode, message: string) {
    super(code, message);
    this.name = 'BankParseError';
  }
}
