import { DomainError } from '@marie/core';

export type FileErrorCode =
  | 'empty_file'
  | 'file_too_large'
  | 'unsupported_file_type'
  | 'invalid_encoding'
  | 'invalid_storage_key'
  /** The database knows the file but the store has no bytes under its key. */
  | 'blob_missing'
  /** The bytes under the key do not hash to what the key and the database say. */
  | 'blob_corrupt'
  /** The store holds different bytes under a key that must be unique to these bytes. Never overwritten. */
  | 'blob_conflict'
  /** The same bytes are already stored as another kind of file (a receipt, a bank statement, a document). A file has one owner. */
  | 'file_kind_conflict'
  /** No stored file has this id in the organization. */
  | 'file_not_found';

/** A file was refused or cannot be read. The message never contains a path. */
export class FileError extends DomainError<FileErrorCode> {
  constructor(code: FileErrorCode, message: string) {
    super(code, message);
    this.name = 'FileError';
  }
}
